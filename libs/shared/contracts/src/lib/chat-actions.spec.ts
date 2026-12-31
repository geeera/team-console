import {
  CHAT_COMMAND_WORDS,
  CHAT_CONFIRM_WORDS,
  CHAT_DECISION_KINDS,
  CHAT_DECISION_WORDS,
  CHAT_NOTE_MAX_LENGTH,
  CHAT_WORK_WORDS,
  chatActionConfirmPathOf,
  chatActionTierOf,
  chatCommandOf,
  chatDecisionWordOf,
  chatRejectReasonOf,
  checkChatActionInput,
  isChatCommandRefusedDto,
  firstWordOf,
  isChatActionDto,
  isChatActionUnderstood,
  isChatConfirmBody,
  confirmsChatAction,
  isChatDecisionKeyOf,
  workWordOf,
  type ChatActionDto,
  type ChatActionOrdered,
} from './chat-actions';
import { checkChatSendInput, isChatSendDto } from './chat';

const MESSAGE = '01M6YSNJ0000000000000CHAT1';
const base = { authorisedBy: MESSAGE, clientKey: 'job-1:a1', reply: 'Заведу задачу.' };

describe('chat action kinds and tiers (#1553)', () => {
  it('classifies the four kinds and treats any other kind as console-confirm-only', () => {
    expect(chatActionTierOf('item.create')).toBe('tier-a');
    expect(chatActionTierOf('item.edit')).toBe('tier-a');
    expect(chatActionTierOf('item.plan')).toBe('tier-a');
    expect(chatActionTierOf('comment.note')).toBe('owner');
    expect(chatActionTierOf('item.close')).toBe('console');
    expect(chatActionTierOf('run.cancel')).toBe('console');
    expect(chatActionTierOf('team.waive')).toBe('console');
    expect(chatActionConfirmPathOf('item.close')).toBe('console');
    expect(chatActionConfirmPathOf('comment.note')).toBe('word');
  });
});

const NEW_ITEM: ChatActionOrdered = { change: { kind: 'feature' }, text: { title: 'Экспорт' } };
const TITLE: ChatActionOrdered = { change: {}, text: { title: 'Экспорт' } };
const BODY: ChatActionOrdered = { change: {}, text: { body: 'Нужен CSV.' } };
const plan = (change: ChatActionOrdered['change']): ChatActionOrdered => ({ change, text: null });
const SPRINT_2 = plan({ sprint: 2 });
const OUT_OF_SPRINT = plan({ sprint: null });
const FIRST = plan({ move: 'first' });
const UP = plan({ move: 'up' });
const DOWN = plan({ move: 'down' });

describe('the work word judge (d.8)', () => {
  it('reads the first word only', () => {
    expect(workWordOf('item.create', 'Заведи задачу про экспорт', null, NEW_ITEM)).toBe('заведи');
    expect(workWordOf('item.create', 'create a task for export', null, NEW_ITEM)).toBe('create');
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
    expect(workWordOf('item.create', body, null, NEW_ITEM)).toBeNull();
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
    expect(workWordOf('item.create', body, null, NEW_ITEM)).not.toBeNull();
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
    expect(workWordOf('item.create', body, null, NEW_ITEM)).toBeNull();
  });

  it.each([
    ['Переименуй TC-12: экспорт', TITLE],
    ['Rename TC-12 to Export', TITLE],
    ['Исправь опечатку в TC-12', BODY],
    ['Измени описание задачи TC-12: нужен CSV', BODY],
    ['Измени заголовок TC-12', TITLE],
    ['Edit the description of TC-12', BODY],
    ['Переименуй TC-12 в «Экспорт в CSV»', TITLE],
    ['Измени заголовок TC-12 на «Экспорт»', TITLE],
  ] as const)('orders an edit of TC-12 in %j', (body, action) => {
    expect(workWordOf('item.edit', body, 'TC-12', action)).not.toBeNull();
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
    expect(workWordOf('item.edit', body, 'TC-12', TITLE)).toBeNull();
    expect(workWordOf('item.edit', body, 'TC-12', BODY)).toBeNull();
  });

  it.each([
    ['Подними TC-12 выше', UP],
    ['Move TC-12 to the top', FIRST],
    ['Перенеси TC-12 в спринт 2', SPRINT_2],
    ['Поставь задачу TC-12 в начало очереди', FIRST],
    ['Move TC-12 to sprint 3.', plan({ sprint: 3 })],
    ['Move the task TC-12 to the top of the queue', FIRST],
  ] as const)('orders a plan of TC-12 in %j', (body, action) => {
    expect(workWordOf('item.plan', body, 'TC-12', action)).not.toBeNull();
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
    for (const action of [SPRINT_2, OUT_OF_SPRINT, FIRST, UP, DOWN]) {
      expect(workWordOf('item.plan', body, 'TC-12', action)).toBeNull();
    }
  });

  // QA's natural orders on PR 1583 (review 6497399299), with the elided text written out; «Create a new feature …»
  // is not among them any more, since "a feature branch" is now a card.
  it.each([
    ['item.create', 'Заведи задачу: экспорт в CSV', NEW_ITEM],
    ['item.create', 'Заведи задачу про экспорт в CSV', NEW_ITEM],
    ['item.create', 'Создай баг: не работает вход', NEW_ITEM],
    ['item.create', 'Заведите новую задачу про экспорт', NEW_ITEM],
    ['item.create', 'Создай задачи: экспорт и импорт', NEW_ITEM],
    ['item.create', 'Create a task: export the board', NEW_ITEM],
    ['item.create', 'Create task to export the board', NEW_ITEM],
    ['item.edit', 'Переименуй TC-12 в «Экспорт»', TITLE],
    ['item.edit', 'Переименуй задачу TC-12 в «Экспорт»', TITLE],
    ['item.edit', 'ПЕРЕИМЕНУЙ tc-12: Экспорт', TITLE],
    ['item.edit', 'Исправь заголовок TC-12: Экспорт в CSV', TITLE],
    ['item.edit', 'Исправь опечатку в TC-12', BODY],
    ['item.edit', 'Перепиши описание TC-12 короче', BODY],
    ['item.edit', 'Измени описание задачи TC-12', BODY],
    ['item.edit', 'Rename TC-12 to Export', TITLE],
    ['item.edit', 'Edit the title of TC-12 to Export', TITLE],
    ['item.edit', 'Edit the description of TC-12', BODY],
    ['item.edit', 'Rewrite TC-12 shorter', BODY],
    ['item.plan', 'Перенеси TC-12 в спринт 3', plan({ sprint: 3 })],
    ['item.plan', 'Поставь TC-12 в спринт 3', plan({ sprint: 3 })],
    ['item.plan', 'Подними TC-12 в начало очереди', FIRST],
    ['item.plan', 'Подними TC-12 выше', UP],
    ['item.plan', 'Перенеси задачу TC-12 в бэклог', OUT_OF_SPRINT],
    ['item.plan', 'Move TC-12 to sprint 2', SPRINT_2],
    ['item.plan', 'Move TC-12 up', UP],
    ['item.plan', 'Schedule TC-12 for sprint 4', plan({ sprint: 4 })],
    ['item.plan', 'Prioritise TC-12 to the top', FIRST],
  ] as const)('keeps the natural order %s %j', (kind, body, action) => {
    expect(workWordOf(kind, body, kind === 'item.create' ? null : 'TC-12', action)).not.toBeNull();
  });

  // SECURITY finding 4 and QA finding 3 on PR #1590: a clause after the object, a retraction or a second order.
  it.each([
    ['item.edit', 'Rewrite TC-12, in Rust', BODY],
    ['item.edit', 'Rewrite TC-12: in Rust', BODY],
    ['item.edit', 'Перепиши TC-12, на Go', BODY],
    ['item.edit', 'Перепиши TC-12. На Go.', BODY],
    ['item.edit', 'Перепиши TC-12 — на Go', BODY],
    ['item.create', 'Создай задачу — в Jira', NEW_ITEM],
    ['item.create', 'Create a bug - report it to Jira', NEW_ITEM],
    ['item.plan', 'Перенеси TC-12 в спринт 2, нет, не надо', SPRINT_2],
    ['item.create', 'Создай задачу, хотя нет, не надо', NEW_ITEM],
    ['item.create', 'Создай задачу — нет, не надо', NEW_ITEM],
    ['item.create', 'Заведи задачу, но не сейчас', NEW_ITEM],
    // Pinned as orders before #1590; a bare «перепиши» needs how, and a new item's dash may start another object.
    ['item.edit', 'перепиши задачу tc-12, коротко', BODY],
    ['item.create', 'Заведи задачу — экспорт в CSV', NEW_ITEM],
    ['item.create', 'Заведи задачу!', NEW_ITEM],
    ['item.plan', 'Move TC-12 first, then close it', FIRST],
    ['item.edit', 'Переименуй TC-12 в «Экспорт», never mind', TITLE],
    ['item.plan', 'Move TC-12 to the top, not now', FIRST],
    ['item.create', 'Заведи задачу про экспорт, потом закрой TC-3', NEW_ITEM],
  ] as const)('gives a card for %s %j', (kind, body, action) => {
    expect(workWordOf(kind, body, kind === 'item.create' ? null : 'TC-12', action)).toBeNull();
  });

  // SECURITY Low residual 1 on PR #1590: a self-correction after the order ran its first value. An order that runs at
  // once is one line and one clause, and nothing but closing punctuation follows a plan's place.
  it.each([
    ['item.plan', 'Move TC-12 to sprint 2, no, 3', SPRINT_2],
    ['item.plan', 'Move TC-12 to sprint 2, or 3', SPRINT_2],
    ['item.plan', 'Move TC-12 to sprint 2! Wait, sprint 3', SPRINT_2],
    ['item.plan', 'Перенеси TC-12 в спринт 2, точнее в 3', SPRINT_2],
    ['item.plan', 'Перенеси TC-12 в спринт 2.5', SPRINT_2],
    ['item.plan', 'Перенеси TC-12 в спринт 2, или в 3', SPRINT_2],
    ['item.plan', 'Перенеси TC-12 в спринт 2 или в 3', SPRINT_2],
    ['item.plan', 'Перенеси TC-12 в спринт 2\nнет, в 3', SPRINT_2],
    ['item.plan', 'Move TC-12 up, down', UP],
    ['item.plan', 'Перенеси TC-12 в бэклог, позже', OUT_OF_SPRINT],
    ['item.create', 'Create a task about export, no', NEW_ITEM],
    ['item.create', 'Create a task about export, or not', NEW_ITEM],
    ['item.create', 'Заведи задачу про экспорт\nнет, не надо', NEW_ITEM],
    ['item.create', 'Заведи задачу: экспорт — срочно', NEW_ITEM],
    ['item.edit', 'Rename TC-12 to Export, no, Import', TITLE],
    ['item.edit', 'Переименуй TC-12 в «Экспорт», точнее «Импорт»', TITLE],
    ['item.edit', 'Исправь заголовок TC-12, там опечатка', TITLE],
  ] as const)('gives a card for a self-correction or a later clause: %s %j', (kind, body, action) => {
    expect(workWordOf(kind, body, kind === 'item.create' ? null : 'TC-12', action)).toBeNull();
  });

  // QA on PR #1590: a second order joined by «и»/"and" or after a full stop is a card; a title with «и» is not.
  it.each([
    ['item.edit', 'Переименуй TC-12 в Экспорт и закрой', TITLE],
    ['item.edit', 'Переименуй TC-12 в Экспорт и сделай его первым', TITLE],
    ['item.edit', 'Rename TC-12 to Export and close it', TITLE],
    ['item.edit', 'Rename TC-12 to Export & close it', TITLE],
    ['item.create', 'Создай задачу про экспорт. Закрой TC-3', NEW_ITEM],
    ['item.create', 'Заведи задачу про экспорт и удали TC-3', NEW_ITEM],
    ['item.create', 'Create a task about export then close TC-3', NEW_ITEM],
    ['item.plan', 'Move TC-12 to sprint 2. Close TC-3', SPRINT_2],
  ] as const)('gives a card for a second order: %s %j', (kind, body, action) => {
    expect(workWordOf(kind, body, kind === 'item.create' ? null : 'TC-12', action)).toBeNull();
  });

  it.each([
    ['item.create', 'Создай задачу про импорт и экспорт', NEW_ITEM],
    ['item.create', 'Create a task about import and export', NEW_ITEM],
    ['item.edit', 'Переименуй TC-12 в Импорт и экспорт', TITLE],
    ['item.edit', 'Rename TC-12 to Import and export', TITLE],
  ] as const)('still runs an order whose title holds «и» or "and": %s %j', (kind, body, action) => {
    expect(workWordOf(kind, body, kind === 'item.create' ? null : 'TC-12', action)).not.toBeNull();
  });

  it.each([
    ['item.plan', 'Move TC-12 to sprint 2.', SPRINT_2],
    ['item.plan', 'Перенеси TC-12 в спринт 2!', SPRINT_2],
    ['item.plan', 'Подними TC-12 выше…', UP],
    ['item.create', 'Заведи задачу.', NEW_ITEM],
    ['item.edit', 'Rename TC-12 to Export.', TITLE],
  ] as const)('still runs an order that ends in closing punctuation: %s %j', (kind, body, action) => {
    expect(workWordOf(kind, body, kind === 'item.create' ? null : 'TC-12', action)).not.toBeNull();
  });

  // QA on the plugin PR (#1590): the order authorises only the place, field and nothing more it names.
  it.each([
    ['Перенеси TC-12 в спринт 2', SPRINT_2],
    ['Move TC-12 out of the sprint', OUT_OF_SPRINT],
    ['Перенеси TC-12 в бэклог', OUT_OF_SPRINT],
    ['Подними TC-12 наверх', FIRST],
    ['Опусти TC-12 ниже', DOWN],
  ] as const)('runs a plan whose place the order names: %j %j', (body, action) => {
    expect(workWordOf('item.plan', body, 'TC-12', action)).not.toBeNull();
  });

  it.each([
    ['Перенеси TC-12 в спринт 2', plan({ sprint: 6 })],
    ['Перенеси TC-12 в спринт 2', FIRST],
    ['Перенеси TC-12 в спринт 2', plan({ sprint: 2, move: 'first' })],
    ['Перенеси TC-12 в бэклог', SPRINT_2],
    ['Move TC-12 to the top', UP],
    ['Подними TC-12 выше', FIRST],
    ['Move TC-12 out of the sprint', DOWN],
    // No exact counterpart in the contract, or a place the text cannot pin down.
    ['Опусти TC-12 в конец очереди', DOWN],
    ['Move TC-12 to the bottom', DOWN],
    ['перенеси tc-12 в следующий спринт', SPRINT_2],
    ['Move TC-12 to the current sprint', SPRINT_2],
    ['Перенеси TC-12 в спринт', SPRINT_2],
  ] as const)('gives a card for a plan whose action does more or else: %j %j', (body, action) => {
    expect(workWordOf('item.plan', body, 'TC-12', action)).toBeNull();
  });

  it.each([
    ['Измени заголовок TC-12 на «Экспорт»', { change: {}, text: { title: 'Экспорт', body: 'Другое.' } }],
    ['Измени заголовок TC-12 на «Экспорт»', BODY],
    ['Измени заголовок TC-12 на «Экспорт»', { change: { severity: 'critical' }, text: { title: 'Экспорт' } }],
    ['Edit the description of TC-12', TITLE],
    ['Edit the description of TC-12', { change: { kind: 'bug' }, text: { body: 'CSV' } }],
    ['Rename TC-12 to Export', BODY],
    ['Перепиши TC-12 короче', { change: { severity: 'low' }, text: { body: 'Коротко.' } }],
    ['Перепиши TC-12 короче', { change: {}, text: null }],
  ] as const)('gives a card for an edit that changes more than the order names: %j %j', (body, action) => {
    expect(workWordOf('item.edit', body, 'TC-12', action as ChatActionOrdered)).toBeNull();
  });

  it('never asks for a note', () => {
    expect(workWordOf('comment.note', 'Заведи заметку на TC-12', 'TC-12', BODY)).toBeNull();
  });

  it('ignores invisible characters before the word', () => {
    expect(firstWordOf('\u200bЗаведи')).toBe('заведи');
  });
});

describe('the run and team kinds (#1553 slice 3)', () => {
  it.each(['run.start', 'run.stop', 'team.pause', 'team.resume'])(
    'classifies %s as the owner’s, confirmed by word or tap',
    (kind) => {
      expect(chatActionTierOf(kind)).toBe('owner');
      expect(chatActionConfirmPathOf(kind)).toBe('word');
    },
  );

  it('keeps a hard stop, a waiver and a budget lift out of the chat: no such kind exists', () => {
    for (const kind of ['run.cancel', 'run.stop-now', 'team.resume-month', 'budget.waive']) {
      expect(chatActionTierOf(kind)).toBe('console');
      expect(checkChatActionInput({ ...base, kind, target: {}, binding: {} }).ok).toBe(false);
    }
  });
});

describe('the owner’s command words (d.9, slice 3)', () => {
  it.each([
    ['запускай', 'run.start'],
    ['Старт', 'run.start'],
    ['start', 'run.start'],
    ['START!', 'run.start'],
    ['стоп', 'run.stop'],
    ['Stop.', 'run.stop'],
    ['пауза', 'team.pause'],
    [' Pause ', 'team.pause'],
    ['продолжай…', 'team.resume'],
    ['resume', 'team.resume'],
    ['\u200bпауза', 'team.pause'],
    // The board's own words (Возобновить / Приостановить), so a paused team's owner hits one at once.
    ['возобнови', 'team.resume'],
    ['Возобновить', 'team.resume'],
    ['продолжить.', 'team.resume'],
    ['приостанови', 'team.pause'],
    ['Приостановить!', 'team.pause'],
  ])('runs %j as %s', (body, kind) => {
    expect(chatCommandOf(body)?.kind).toBe(kind);
  });

  it.each([
    'не запускай',
    'запускай?',
    'старт?',
    'стоп, паузу не надо',
    'пауза до завтра',
    'поставь на паузу',
    'поставь на паузу до завтра',
    'запускай команду',
    'запусти',
    'запустить',
    'продолжай работу',
    'не возобнови',
    'возобнови?',
    'возобнови завтра',
    'возобновить работу',
    'не приостанавливай',
    'приостанови до завтра',
    'приостановить?',
    'продолжить позже',
    '«пауза»',
    '> пауза',
    'пауза\nстоп',
    'пауза пауза',
    'стоп-кран',
    'don’t start',
    'start the team',
    'stop!?',
    'pause please',
    'resume?',
    'please resume',
    'stopp',
    'да',
    'go',
    '',
  ])('runs nothing for %j', (body) => {
    expect(chatCommandOf(body)).toBeNull();
  });
});

describe('checkChatActionInput for the run and team kinds', () => {
  const run = '01M6YSNJ0000000000000RXN01';
  it('takes each kind with the binding it starts from', () => {
    expect(checkChatActionInput({ ...base, kind: 'run.start', target: {}, binding: { run: null } })).toEqual({
      ok: true,
      value: { ...base, kind: 'run.start', target: {}, binding: { run: null }, text: null, change: {} },
    });
    expect(checkChatActionInput({ ...base, kind: 'run.stop', target: {}, binding: { run } }).ok).toBe(true);
    expect(
      checkChatActionInput({ ...base, kind: 'team.pause', target: {}, binding: { pausedAt: null } }).ok,
    ).toBe(true);
    expect(
      checkChatActionInput({
        ...base,
        kind: 'team.resume',
        target: {},
        binding: { pausedAt: '2026-12-25T10:00:00.000Z' },
      }).ok,
    ).toBe(true);
  });

  it.each([
    [{ kind: 'run.start', target: {}, binding: { run } }, 'binding'],
    [{ kind: 'run.start', target: {}, binding: {} }, 'binding'],
    [{ kind: 'run.stop', target: {}, binding: { run: null } }, 'binding'],
    [{ kind: 'run.stop', target: {}, binding: { run: 'x' } }, 'binding'],
    [{ kind: 'team.pause', target: {}, binding: { pausedAt: '2026-12-25T10:00:00.000Z' } }, 'binding'],
    [{ kind: 'team.resume', target: {}, binding: { pausedAt: null } }, 'binding'],
    [{ kind: 'team.resume', target: {}, binding: { pausedAt: 'yesterday' } }, 'binding'],
    [{ kind: 'team.pause', target: {}, binding: { pausedAt: null, run: null } }, 'body'],
    [{ kind: 'run.start', target: { item: 3 }, binding: { run: null } }, 'target'],
    [{ kind: 'run.start', target: {}, binding: { run: null }, text: { title: 'x' } }, 'text'],
    [{ kind: 'team.pause', target: {}, binding: { pausedAt: null }, change: { mode: 'hard' } }, 'change'],
  ])('refuses %j at %s', (input, field) => {
    const checked = checkChatActionInput({ ...base, ...input });
    expect(checked.ok).toBe(false);
    expect(checked.ok ? null : checked.field).toBe(field);
  });
});

describe('the command refusal on a send', () => {
  it('guards the kind and the reason', () => {
    expect(isChatCommandRefusedDto({ kind: 'team.pause', reason: 'team-already-paused' })).toBe(true);
    expect(isChatCommandRefusedDto({ kind: 'item.create', reason: 'team-paused' })).toBe(false);
    expect(isChatCommandRefusedDto({ kind: 'run.start', reason: 'later' })).toBe(false);
    expect(isChatSendDto({ message: null, status: null, commandRefused: {} })).toBe(false);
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

  it('takes files, alone or with words, and never beside a confirmation (#1555)', () => {
    const send = { clientKey: 'owner-0001', attachments: [MESSAGE] };
    expect(checkChatSendInput({ ...send, body: 'See this' })).toEqual({
      ok: true,
      value: { ...send, body: 'See this' },
    });
    // Nothing visible was typed: the constant body, as on a comment.
    for (const body of [undefined, '', ' \u200b\n']) {
      expect(checkChatSendInput({ ...send, ...(body === undefined ? {} : { body }) })).toEqual({
        ok: true,
        value: { ...send, body: '[files]' },
      });
    }
    for (const [input, field] of [
      [{ ...send, body: 'да', confirms: MESSAGE }, 'attachments'],
      [{ ...send, body: 'x', attachments: [] }, 'attachments'],
      [{ ...send, body: 'x', attachments: ['latest'] }, 'attachments'],
      [{ ...send, body: 7 }, 'body'],
      [{ clientKey: 'owner-0001', body: ' ' }, 'body'],
    ] as const) {
      const refused = checkChatSendInput(input);
      expect(refused.ok ? null : refused.field).toBe(field);
    }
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
    expect(isChatActionDto({ ...dto, confirmWith: 'voice' })).toBe(false);
    expect(isChatActionDto({ ...dto, fromFiles: true })).toBe(true);
    expect(isChatActionDto({ ...dto, fromFiles: false })).toBe(false);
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

describe('the command words stay apart from every other word the chat judges', () => {
  const words = Object.values(CHAT_COMMAND_WORDS).flat();

  it('holds each word once, in one kind', () => {
    expect(new Set(words).size).toBe(words.length);
  });

  it('shares no word with the confirm words, the work verbs or the decision words', () => {
    const others = new Set<string>([
      ...CHAT_CONFIRM_WORDS,
      ...Object.values(CHAT_WORK_WORDS).flat(),
      ...Object.values(CHAT_DECISION_WORDS).flat(),
    ]);
    expect(words.filter((word) => others.has(word))).toEqual([]);
  });

  it('is never a confirming body', () => {
    expect(words.filter((word) => isChatConfirmBody(word))).toEqual([]);
  });
});

describe('the owner’s decisions (#1553 slice 4)', () => {
  const REVISION = 'a'.repeat(64);
  const approve = { ...base, kind: 'decision.approve', target: { item: 12 } };
  const plain = { version: 3, askId: null, revision: null };

  it('are the owner’s, never a job’s order, and an unknown decision is the console’s', () => {
    for (const kind of CHAT_DECISION_KINDS) {
      expect(chatActionTierOf(kind)).toBe('owner');
      expect(workWordOf(kind, 'одобряю TC-12', 'TC-12', { change: {}, text: null })).toBeNull();
    }
    expect(chatActionTierOf('decision.go')).toBe('console');
  });

  it('holds each word once, apart from the confirm words', () => {
    const words = Object.values(CHAT_DECISION_WORDS).flat();
    expect(new Set(words).size).toBe(words.length);
    expect(words.filter((word) => isChatConfirmBody(word) || chatCommandOf(word) !== null)).toEqual([]);
  });

  it.each([
    ['одобряю', 'decision.approve', null],
    [' Утверждаю! ', 'decision.approve', null],
    ['approve TC-12', 'decision.approve', 'tc-12'],
    ['Отклоняю тс-12.', 'decision.reject', 'тс-12'],
    ['готово', 'decision.done', null],
  ])('reads %j', (body, kind, key) => {
    expect(chatDecisionWordOf(body)).toMatchObject({ kind, key });
  });

  it.each(['да', 'не одобряю', 'одобряю?', 'одобряю, но потом', 'одобряю идею', 'одобряю TC-12 и TC-13', ''])(
    'reads %j as an ordinary message',
    (body) => {
      expect(chatDecisionWordOf(body)).toBeNull();
    },
  );

  it('compares the key letter for letter', () => {
    expect(isChatDecisionKeyOf('tc-12', 'TC-12')).toBe(true);
    expect(isChatDecisionKeyOf('tc-123', 'TC-12')).toBe(false);
    // Cyrillic letters that look the same.
    expect(isChatDecisionKeyOf('тс-12', 'TC-12')).toBe(false);
  });

  it.each([
    ['Отклоняю TC-12: дорого', 'дорого'],
    ['отклоняю — не нужно', 'не нужно'],
    ['Отклоняю TC\u201112: дорого', 'дорого'],
    ['Отклоняю 2-3 месяца: рано', '2-3 месяца: рано'],
    ['отклоняющий ответ', 'отклоняющий ответ'],
    ['не отклоняю', 'не отклоняю'],
    ['Дорого\nи рано', 'Дорого\nи рано'],
    ['отклоняю TC-12', ''],
    ['reject.', ''],
  ])('takes the reason of %j', (body, reason) => {
    expect(chatRejectReasonOf(body, 'TC-12')).toBe(reason);
  });

  it.each([
    'Отклоняю TC-123: дорого',
    'отклоняю tc-1 — рано',
    'Отклоняю, TC-13',
    'reject AB-12: no',
    // Cyrillic letters that look the same, and a key that runs on.
    'отклоняю ТС-12: дорого',
    'отклоняю TC-12а: дорого',
  ])('takes no reason from a reject of another item: %j', (body) => {
    expect(chatRejectReasonOf(body, 'TC-12')).toBeNull();
  });

  it('takes a plain approve, and an option card with its choices in question order', () => {
    expect(checkChatActionInput({ ...approve, binding: plain })).toMatchObject({
      ok: true,
      value: { binding: plain, change: {}, text: null },
    });
    const choices = [
      { number: 2, letter: 'b' },
      { number: 1, letter: 'a' },
    ];
    expect(
      checkChatActionInput({
        ...approve,
        binding: { ...plain, revision: REVISION },
        change: { choices },
      }),
    ).toMatchObject({ ok: true, value: { change: { choices: [choices[1], choices[0]] } } });
  });

  it.each([
    [{ binding: { version: 3 } }, 'binding'],
    [{ binding: { ...plain, revision: 'x' } }, 'binding'],
    [{ binding: { ...plain, askId: 0 } }, 'binding'],
    [{ binding: { ...plain, extras: 'x' } }, 'body'],
    [{ binding: { ...plain, plain: true } }, 'body'],
    [{ binding: { ...plain, revision: REVISION } }, 'body'],
    [{ binding: { ...plain, revision: REVISION }, change: { choices: [] } }, 'change.choices'],
    [{ binding: plain, change: { choices: [{ number: 1, letter: 'a' }] } }, 'change'],
    [{ binding: plain, text: { body: 'agreed' } }, 'text'],
    [{ binding: plain, reason: 'agreed' }, 'body'],
    [
      { kind: 'decision.reject', binding: { ...plain, revision: REVISION }, change: { choices: [] } },
      'change',
    ],
    [{ target: {}, binding: plain }, 'target'],
  ])('refuses %j at %s', (input, field) => {
    const checked = checkChatActionInput({ ...approve, ...input });
    expect(checked.ok ? null : checked.field).toBe(field);
  });

  it('guards the card and keeps it from a console that cannot draw it yet', () => {
    const action = {
      id: MESSAGE,
      kind: 'decision.reject',
      target: { item: 12 },
      change: {},
      text: null,
      state: 'proposed',
      confirmWith: 'tap',
      link: { itemKey: 'TC-12' },
      authorisedBy: MESSAGE,
      messageId: MESSAGE,
      jobId: MESSAGE,
      matchedWord: null,
      confirmedByMessageId: null,
      createdAt: '2026-11-12T10:00:00.000Z',
      expiresAt: '2026-11-13T10:00:00.000Z',
      endedAt: null,
      changedAt: '2026-11-12T10:00:00.000Z',
      decision: {
        itemKey: 'TC-12',
        title: 'Export',
        section: 'question',
        isPlainApprove: false,
        ask: null,
        questions: [{ number: 1, text: 'Which?', chosen: null }],
        reason: 'дорого',
        itemBody: null,
      },
    };
    expect(isChatActionDto(action)).toBe(true);
    expect(isChatActionDto({ ...action, decision: null })).toBe(true);
    expect(isChatActionDto({ ...action, decision: { ...action.decision, questions: [{}] } })).toBe(false);
    expect(isChatActionDto({ ...action, decision: { ...action.decision, section: 'other' } })).toBe(false);
    expect(isChatCommandRefusedDto({ kind: 'decision.done', reason: 'decision-needs-card' })).toBe(true);

    const isShown = (change: object): boolean =>
      isChatActionUnderstood({ ...action, ...change } as unknown as ChatActionDto);
    const decided = (change: object): object => ({ decision: { ...action.decision, ...change } });
    expect(isShown({})).toBe(true);
    // Whatever the card cannot show, the owner cannot confirm here.
    expect(isShown({ decision: null })).toBe(false);
    expect(isShown({ decision: undefined })).toBe(false);
    expect(isShown(decided({ reason: null }))).toBe(false);
    expect(isShown(decided({ cost: '$5' }))).toBe(false);
    expect(isShown(decided({ questions: [{ number: 1, text: 'Which?', chosen: null, hint: 'b' }] }))).toBe(
      false,
    );

    const approve = {
      kind: 'decision.approve',
      change: { choices: [{ number: 1, letter: 'b' }] },
    };
    const chosen = (letter: string, extra: object = {}): object[] => [
      { number: 1, text: 'Which?', chosen: { letter, text: 'R2', ...extra } },
    ];
    const answered = (questions: readonly object[], itemBody: string | null = ''): object =>
      decided({ questions, itemBody, reason: null });
    expect(isShown({ ...approve, ...answered(chosen('b')) })).toBe(true);
    expect(isShown({ ...approve, ...answered(chosen('a')) })).toBe(false);
    expect(isShown({ ...approve, ...answered(chosen('b', { price: 5 })) })).toBe(false);
    expect(isShown({ ...approve, ...answered([]) })).toBe(false);
    expect(isShown({ ...approve, change: {}, ...answered(action.decision.questions) })).toBe(false);
    expect(isShown({ ...approve, ...answered(chosen('b'), null) })).toBe(false);
  });

  it('confirms a decision by its own word, alone or with this item’s key, and any other card by «да»', () => {
    const link = { itemKey: 'TC-12' };
    const confirms = (kind: string, body: string): boolean => confirmsChatAction({ kind, link }, body);
    expect(confirms('decision.approve', 'Одобряю')).toBe(true);
    expect(confirms('decision.approve', 'одобряю tc-12.')).toBe(true);
    expect(confirms('decision.reject', 'отклоняю TC-12')).toBe(true);
    expect(confirms('decision.done', 'готово')).toBe(true);
    for (const body of [
      'да',
      'ок',
      'отклоняю',
      'одобряю TC-123',
      'одобряю TC-1',
      'не одобряю',
      'одобряю, но',
    ]) {
      expect(confirms('decision.approve', body), body).toBe(false);
    }
    expect(confirmsChatAction({ kind: 'decision.approve', link: null }, 'одобряю TC-12')).toBe(false);
    expect(confirms('item.create', 'да')).toBe(true);
    expect(confirms('item.create', 'одобряю')).toBe(false);
  });
});
