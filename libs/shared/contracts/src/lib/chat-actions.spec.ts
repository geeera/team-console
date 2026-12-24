import {
  CHAT_NOTE_MAX_LENGTH,
  chatActionConfirmPathOf,
  chatActionTierOf,
  checkChatActionInput,
  firstWordOf,
  isChatActionDto,
  isChatActionUnderstood,
  isChatConfirmBody,
  workWordOf,
  type ChatActionDto,
} from './chat-actions';
import { checkChatSendInput } from './chat';

const MESSAGE = '01M6YSNJ0000000000000CHAT1';
const base = { authorisedBy: MESSAGE, clientKey: 'job-1:a1', reply: 'Заведу задачу.' };

describe('chat action kinds and tiers (#1553)', () => {
  it('classifies the four kinds and treats any other kind as console-confirm-only', () => {
    expect(chatActionTierOf('item.create')).toBe('tier-a');
    expect(chatActionTierOf('item.edit')).toBe('tier-a');
    expect(chatActionTierOf('item.plan')).toBe('tier-a');
    expect(chatActionTierOf('comment.note')).toBe('owner');
    expect(chatActionTierOf('item.close')).toBe('console');
    expect(chatActionTierOf('run.start')).toBe('console');
    expect(chatActionConfirmPathOf('item.close')).toBe('console');
    expect(chatActionConfirmPathOf('comment.note')).toBe('word');
  });
});

describe('the work word judge (d.8)', () => {
  it('reads the first word only', () => {
    expect(workWordOf('item.create', 'Заведи задачу про экспорт', null)).toBe('заведи');
    expect(workWordOf('item.create', 'create a task for export', null)).toBe('create');
  });

  it.each([
    'не заводи задачу',
    '«заведи задачу»',
    '"заведи задачу"',
    '> заведи задачу',
    'что по прогрессу?',
    'пожалуйста, заведи задачу',
    '',
  ])('asks for nothing in %j', (body) => {
    expect(workWordOf('item.create', body, null)).toBeNull();
  });

  it.each([
    'Заведи новую задачу: экспорт',
    'Создайте задачу про экспорт',
    'заведи  баг: не работает вход',
    'Create a new task: export',
    'Заведи задачу',
    'Заведи задачу о выгрузке',
    'Create a task about the CSV export',
  ])('orders a new item in %j', (body) => {
    expect(workWordOf('item.create', body, null)).not.toBeNull();
  });

  it.each([
    'Добавь заметку к TC-5',
    'Добавь задачу TC-5 в спринт 2',
    'Add TC-5 to sprint 2',
    'File TC-5 under exports',
    'Заведи заметку',
    'Создай задачу TC-5 заново',
    'Заведи задачу?',
    'Заведи\nзадачу',
    // SECURITY's residuals on PR 1583: the noun is the start of another object.
    'Create a feature branch for TC-12',
    'Create a bug report',
    'Create a task list',
    'Создай задачу в Jira',
  ])('orders no new item in %j', (body) => {
    expect(workWordOf('item.create', body, null)).toBeNull();
  });

  it.each([
    'Переименуй TC-12: экспорт',
    'Rename TC-12 to Export',
    'Исправь опечатку в TC-12',
    'Измени описание задачи TC-12: нужен CSV',
    'Измени заголовок TC-12',
    'Edit the description of TC-12',
    'Переименуй TC-12 в «Экспорт в CSV»',
    'Измени заголовок TC-12 на «Экспорт»',
  ])('orders an edit of TC-12 in %j', (body) => {
    expect(workWordOf('item.edit', body, 'TC-12')).not.toBeNull();
  });

  it.each([
    'Уточни, что с TC-12?',
    'Уточни статус TC-12',
    'Update me on TC-12 please',
    'Change of plans: what is blocking TC-12?',
    'Change of plans, TC-12 waits',
    // The defect in the product, not the item's text.
    'Исправь TC-12',
    'Исправь опечатку',
    'Переименуй TC-123',
    'Переименуй TC-12-3',
    'Исправь опечатку в TC-1. Клиент пишет: TC-12 не работает',
    'Исправь описание\nTC-12',
    'Переименуй кнопку, см. TC-12',
    'Переименуй TC-12?',
    // What follows the key orders a change of the product, not of the item's text.
    'Перепиши TC-12 на Go',
    'Rewrite TC-12 in Rust',
    "Rename TC-12's endpoint to /v2",
    'Измени TC-12 на Go',
    'Перепиши описание TC-12 в Notion',
  ])('orders no edit of TC-12 in %j', (body) => {
    expect(workWordOf('item.edit', body, 'TC-12')).toBeNull();
  });

  it.each([
    'перенеси tc-12 в следующий спринт',
    'Подними TC-12 выше',
    'Move TC-12 to the top',
    'Перенеси TC-12 в спринт 2',
    'Поставь задачу TC-12 в начало очереди',
    'Перенеси TC-12 в бэклог, позже',
    'Move TC-12 to sprint 3.',
    'Move the task TC-12 to the top of the queue',
  ])('orders a plan of TC-12 in %j', (body) => {
    expect(workWordOf('item.plan', body, 'TC-12')).not.toBeNull();
  });

  it.each([
    'Заведи TC-12',
    'Поставь TC-12 на паузу',
    'Move TC-12 to done',
    'Поставь TC-12 на паузу, спринт подождёт',
    'Перенеси TC-1 в спринт 2, TC-12 не трогай',
    'Schedule a call about TC-12 this sprint',
    'Move TC-12 upstairs',
    'Schedule TC-12 demo at the top of the hour',
    'Move TC-12 discussion up to Monday',
    'Перенеси TC-12 — не в спринт, а в архив',
    'Перенеси TC-12 в спринт 2 и закрой TC-13',
    'Move TC-12 up to Monday',
  ])('orders no plan of TC-12 in %j', (body) => {
    expect(workWordOf('item.plan', body, 'TC-12')).toBeNull();
  });

  // QA's natural orders on PR 1583 (review 6497399299), with the elided text written out; «Create a new feature …»
  // is not among them any more, since "a feature branch" is now a card.
  it.each([
    ['item.create', 'Заведи задачу: экспорт в CSV'],
    ['item.create', 'Заведи задачу про экспорт в CSV'],
    ['item.create', 'Создай баг: не работает вход'],
    ['item.create', 'Заведите новую задачу про экспорт'],
    ['item.create', 'Создай задачи: экспорт и импорт'],
    ['item.create', 'Create a task: export the board'],
    ['item.create', 'Create task to export the board'],
    ['item.edit', 'Переименуй TC-12 в «Экспорт»'],
    ['item.edit', 'Переименуй задачу TC-12 в «Экспорт»'],
    ['item.edit', 'ПЕРЕИМЕНУЙ tc-12: Экспорт'],
    ['item.edit', 'Исправь заголовок TC-12: Экспорт в CSV'],
    ['item.edit', 'Исправь опечатку в TC-12'],
    ['item.edit', 'Перепиши описание TC-12 короче'],
    ['item.edit', 'Измени описание задачи TC-12'],
    ['item.edit', 'Rename TC-12 to Export'],
    ['item.edit', 'Edit the title of TC-12 to Export'],
    ['item.edit', 'Edit the description of TC-12'],
    ['item.edit', 'Rewrite TC-12 shorter'],
    ['item.plan', 'Перенеси TC-12 в спринт 3'],
    ['item.plan', 'Поставь TC-12 в спринт 3'],
    ['item.plan', 'Подними TC-12 в начало очереди'],
    ['item.plan', 'Подними TC-12 выше'],
    ['item.plan', 'Перенеси задачу TC-12 в бэклог'],
    ['item.plan', 'Move TC-12 to sprint 2'],
    ['item.plan', 'Move TC-12 up'],
    ['item.plan', 'Schedule TC-12 for sprint 4'],
    ['item.plan', 'Prioritise TC-12 to the top'],
  ] as const)('keeps the natural order %s %j', (kind, body) => {
    expect(workWordOf(kind, body, kind === 'item.create' ? null : 'TC-12')).not.toBeNull();
  });

  // SECURITY finding 4 and QA finding 3 on PR #1590: a clause after the object, a retraction or a second order.
  it.each([
    ['item.edit', 'Rewrite TC-12, in Rust'],
    ['item.edit', 'Rewrite TC-12: in Rust'],
    ['item.edit', 'Перепиши TC-12, на Go'],
    ['item.edit', 'Перепиши TC-12. На Go.'],
    ['item.edit', 'Перепиши TC-12 — на Go'],
    ['item.create', 'Создай задачу — в Jira'],
    ['item.create', 'Create a bug - report it to Jira'],
    ['item.plan', 'Перенеси TC-12 в спринт 2, нет, не надо'],
    ['item.create', 'Создай задачу, хотя нет, не надо'],
    ['item.create', 'Создай задачу — нет, не надо'],
    ['item.create', 'Заведи задачу, но не сейчас'],
    // Pinned as orders before #1590; a bare «перепиши» needs how, and a new item's dash may start another object.
    ['item.edit', 'перепиши задачу tc-12, коротко'],
    ['item.create', 'Заведи задачу — экспорт в CSV'],
    ['item.create', 'Заведи задачу!'],
    ['item.plan', 'Move TC-12 first, then close it'],
    ['item.edit', 'Переименуй TC-12 в «Экспорт», never mind'],
    ['item.plan', 'Move TC-12 to the top, not now'],
    ['item.create', 'Заведи задачу про экспорт, потом закрой TC-3'],
  ] as const)('gives a card for %s %j', (kind, body) => {
    expect(workWordOf(kind, body, kind === 'item.create' ? null : 'TC-12')).toBeNull();
  });

  it('never asks for a note', () => {
    expect(workWordOf('comment.note', 'Заведи заметку на TC-12', 'TC-12')).toBeNull();
  });

  it('ignores invisible characters before the word', () => {
    expect(firstWordOf('\u200bЗаведи')).toBe('заведи');
  });
});

describe('the confirm word (d.9)', () => {
  it.each(['да', 'Да!', ' ok. ', 'Подтверждаю', 'yes'])('confirms with %j', (body) => {
    expect(isChatConfirmBody(body)).toBe(true);
  });

  it.each(['да, но потом', 'не да', 'да да', 'одобряю', 'давай не будем'])(
    'does not confirm with %j',
    (body) => {
      expect(isChatConfirmBody(body)).toBe(false);
    },
  );
});

describe('checkChatActionInput', () => {
  it('takes a new item with its title, body, kind and severity', () => {
    const input = checkChatActionInput({
      ...base,
      kind: 'item.create',
      target: {},
      binding: {},
      text: { title: ' Export\u200b to CSV ', body: 'As a user\u200b…' },
      change: { kind: 'feature', severity: 'low' },
    });
    expect(input).toEqual({
      ok: true,
      value: {
        ...base,
        kind: 'item.create',
        target: {},
        binding: {},
        text: { title: 'Export to CSV', body: 'As a user…' },
        change: { kind: 'feature', severity: 'low' },
      },
    });
  });

  it.each([
    [{ kind: 'item.close', target: { item: 1 }, binding: { version: 1 } }, 'kind'],
    [
      {
        kind: 'item.create',
        target: {},
        binding: {},
        text: { title: 'A' },
        change: { kind: 'feature', labels: ['security'] },
      },
      'body',
    ],
    [
      {
        kind: 'item.create',
        target: {},
        binding: {},
        text: { title: 'A' },
        change: { kind: 'feature', tier: 'heavy' },
      },
      'body',
    ],
    [
      { kind: 'item.edit', target: { item: 1 }, binding: { version: 1 }, change: { addLabels: ['x'] } },
      'body',
    ],
    [{ kind: 'item.edit', target: { item: 1 }, binding: { version: 1 } }, 'text'],
    [
      { kind: 'item.plan', target: { item: 1 }, binding: { version: 1 }, change: { sprint: 2, move: 'up' } },
      'change',
    ],
    [{ kind: 'item.plan', target: { item: 1 }, binding: { version: 1 }, change: {} }, 'change'],
    [
      {
        kind: 'comment.note',
        target: { item: 1 },
        binding: { version: 1 },
        text: { body: 'x'.repeat(CHAT_NOTE_MAX_LENGTH + 1) },
      },
      'text.body',
    ],
    [
      {
        kind: 'comment.note',
        target: { item: 1 },
        binding: { version: 1 },
        text: { body: 'n' },
        agent: 'dev',
      },
      'body',
    ],
    [
      { kind: 'comment.note', target: { item: 1 }, binding: { version: 1 }, text: { body: 'n' }, jobId: 'x' },
      'jobId',
    ],
    [
      {
        kind: 'item.create',
        target: { item: 1 },
        binding: {},
        text: { title: 'A' },
        change: { kind: 'feature' },
      },
      'target',
    ],
  ])('refuses %j (field %s)', (body, field) => {
    const check = checkChatActionInput({ ...base, ...body });
    expect(check.ok).toBe(false);
    expect(check.ok ? null : check.field).toBe(field);
  });

  it('refuses a missing authorising message id', () => {
    const check = checkChatActionInput({ ...base, authorisedBy: 'job-1:1', kind: 'item.plan' });
    expect(check.ok ? null : check.field).toBe('authorisedBy');
  });
});

describe('checkChatSendInput', () => {
  it('takes confirms as an id only', () => {
    expect(checkChatSendInput({ body: 'да', clientKey: 'owner-0001', confirms: MESSAGE })).toEqual({
      ok: true,
      value: { body: 'да', clientKey: 'owner-0001', confirms: MESSAGE },
    });
    const bad = checkChatSendInput({ body: 'да', clientKey: 'owner-0001', confirms: 'latest' });
    expect(bad.ok ? null : bad.field).toBe('confirms');
  });
});

describe('isChatActionDto', () => {
  const dto: ChatActionDto = {
    id: '01M6YSNJ0000000000000ACT01',
    kind: 'item.create',
    target: {},
    change: { kind: 'feature' },
    text: { title: 'Export' },
    state: 'executed',
    confirmWith: null,
    link: { itemKey: 'TC-1' },
    authorisedBy: MESSAGE,
    messageId: '01M6YSNJ0000000000000CHAT2',
    jobId: '01M6YSNJ00000000000000JB01',
    matchedWord: 'заведи',
    confirmedByMessageId: null,
    createdAt: '2026-11-30T10:00:00.000Z',
    expiresAt: '2026-11-30T10:30:00.000Z',
    endedAt: '2026-11-30T10:00:00.000Z',
    changedAt: '2026-11-30T10:00:00.000Z',
  };

  it('accepts a receipt and refuses an unknown state', () => {
    expect(isChatActionDto(dto)).toBe(true);
    expect(isChatActionDto({ ...dto, state: 'running' })).toBe(false);
    expect(isChatActionDto({ ...dto, confirmWith: 'tap' })).toBe(false);
  });

  it('lets a newer Worker’s card through, and says the console does not understand it (#1590)', () => {
    expect(isChatActionUnderstood(dto)).toBe(true);
    const newer = [
      { ...dto, kind: 'decision.approve' },
      { ...dto, target: { item: 3, decision: 7 } },
      { ...dto, change: { kind: 'feature', label: 'urgent' } },
      { ...dto, text: { title: 'Export', footnote: 'more' } },
    ];
    for (const card of newer) {
      expect(isChatActionDto(card)).toBe(true);
      expect(isChatActionUnderstood(card as ChatActionDto)).toBe(false);
    }
    // A member it knows still has to have its type.
    expect(isChatActionDto({ ...dto, text: { title: 7 } })).toBe(false);
    expect(isChatActionDto({ ...dto, target: { item: 0 } })).toBe(false);
  });
});
