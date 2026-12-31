import { isChatPageDto, isChatStatusDto } from './chat';
import {
  CHAT_NOTICE_LIST_MAX,
  CHAT_NOTICES_PER_PAGE,
  checkChatNoticesModeInput,
  isAnyChatNoticeDto,
  isChatNoticeDto,
  isChatNoticeList,
  isChatNoticesModeDto,
} from './chat-notices';

// #1553 slice 5a: the notices' contract. Old clients ignore the new members; a kind a newer API adds passes as a
// generic line; a known kind is drawn only from its own shape.

const RUN = '01M6YSNJ0000000000000000RR';
const AT = '2026-12-31T10:00:00.000Z';
const base = { id: '01M6YSNJ0000000000000000NT', createdAt: AT, updatedAt: AT };

const waiting = {
  ...base,
  kind: 'run.waiting',
  payload: { run: RUN, step: 2, reason: 'owner', items: [12, 14], itemCount: 3 },
};
const ended = {
  ...base,
  kind: 'run.ended',
  payload: { run: RUN, reason: 'done', steps: 4, items: [], itemCount: 0 },
};
const paused = {
  ...base,
  kind: 'team.paused',
  payload: { pausedBy: 'system:budget', pausedAt: AT, job: null },
};
const opened = {
  ...base,
  kind: 'question.opened',
  payload: { events: [{ at: AT, item: 3, ask: 9, category: 'money' }], count: 4 },
};

const status = {
  wake: 'idle',
  pending: 0,
  job: null,
  runnerAvailability: 'ready',
  pausedBy: null,
  latestMessageId: null,
};

describe('the notice guards', () => {
  it('admit each kind with its own payload', () => {
    for (const notice of [waiting, ended, paused, opened]) {
      expect(isChatNoticeDto(notice)).toBe(true);
      expect(isAnyChatNoticeDto(notice)).toBe(true);
    }
  });

  it('refuse a known kind whose payload does not fit, so its words never come from a wrong shape', () => {
    const wrong = [
      { ...waiting, payload: { ...waiting.payload, reason: 'whenever' } },
      { ...waiting, payload: { ...waiting.payload, itemCount: 1 } },
      { ...ended, payload: { ...ended.payload, reason: 'stopped' } },
      { ...paused, payload: { ...paused.payload, pausedBy: 'owner' } },
      { ...opened, payload: { events: [], count: 0 } },
      {
        ...opened,
        payload: {
          events: Array.from({ length: CHAT_NOTICE_LIST_MAX + 1 }, () => opened.payload.events[0]),
          count: 30,
        },
      },
      { ...paused, payload: { ...paused.payload, title: undefined, job: 'Approve TC-9' } },
    ];
    for (const notice of wrong) {
      expect(isChatNoticeDto(notice)).toBe(false);
      expect(isAnyChatNoticeDto(notice)).toBe(false);
    }
  });

  it('keep a kind a newer API adds as a generic line', () => {
    const later = { ...base, kind: 'run.skipped', payload: { reason: 'no-runner' } };
    expect(isChatNoticeDto(later)).toBe(false);
    expect(isAnyChatNoticeDto(later)).toBe(true);
    expect(isAnyChatNoticeDto({ ...later, kind: 'Run Skipped' })).toBe(false);
  });

  it('bound a page’s notices', () => {
    expect(isChatNoticeList(Array.from({ length: CHAT_NOTICES_PER_PAGE }, () => opened))).toBe(true);
    expect(isChatNoticeList(Array.from({ length: CHAT_NOTICES_PER_PAGE + 1 }, () => opened))).toBe(false);
  });
});

describe('the chat page and status with notices', () => {
  it('pass without the new members, as an older API answers', () => {
    expect(isChatPageDto({ messages: [], nextCursor: null })).toBe(true);
    expect(isChatStatusDto(status)).toBe(true);
  });

  it('pass with them, and refuse them malformed', () => {
    expect(isChatPageDto({ messages: [], nextCursor: null, notices: [opened] })).toBe(true);
    expect(isChatPageDto({ messages: [], nextCursor: null, notices: [{ ...opened, id: 'x' }] })).toBe(false);
    expect(
      isChatStatusDto({
        ...status,
        latestNoticeId: base.id,
        latestNoticeChangedAt: AT,
        chatNotices: 'quiet',
      }),
    ).toBe(true);
    expect(isChatStatusDto({ ...status, chatNotices: 'loud' })).toBe(false);
    expect(isChatStatusDto({ ...status, latestNoticeId: 'x' })).toBe(false);
  });
});

describe('checkChatNoticesModeInput', () => {
  it('takes exactly {mode} with one of the modes', () => {
    expect(checkChatNoticesModeInput({ mode: 'off' })).toEqual({ ok: true, value: { mode: 'off' } });
    for (const bad of [{}, { mode: 'loud' }, { mode: 'on', extra: true }, null, ['on']]) {
      expect(checkChatNoticesModeInput(bad).ok).toBe(false);
    }
    expect(isChatNoticesModeDto({ mode: 'quiet' })).toBe(true);
    expect(isChatNoticesModeDto({ mode: 'quiet', more: 1 })).toBe(false);
  });
});
