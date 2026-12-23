import {
  CHAT_NOTE_MAX_LENGTH,
  chatActionConfirmPathOf,
  chatActionTierOf,
  checkChatActionInput,
  firstWordOf,
  isChatActionDto,
  isChatConfirmBody,
  mentionsItemKey,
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

  it('needs the target key for an edit or a plan', () => {
    expect(workWordOf('item.edit', 'Исправь TC-12: опечатка', 'TC-12')).toBe('исправь');
    expect(workWordOf('item.edit', 'Исправь TC-123', 'TC-12')).toBeNull();
    expect(workWordOf('item.edit', 'Исправь опечатку', 'TC-12')).toBeNull();
    expect(workWordOf('item.plan', 'перенеси tc-12 в следующий спринт', 'TC-12')).toBe('перенеси');
    expect(workWordOf('item.plan', 'Заведи TC-12', 'TC-12')).toBeNull();
  });

  it('never asks for a note', () => {
    expect(workWordOf('comment.note', 'Заведи заметку на TC-12', 'TC-12')).toBeNull();
  });

  it('ignores invisible characters before the word', () => {
    expect(firstWordOf('\u200bЗаведи')).toBe('заведи');
    expect(mentionsItemKey('see TC-4, please', 'TC-4')).toBe(true);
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
});
