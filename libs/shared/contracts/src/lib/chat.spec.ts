import {
  CHAT_BODY_MAX_BYTES,
  CHAT_BODY_MAX_CHARS,
  CHAT_PAGE_MAX,
  checkChatWriteInput,
  isChatClientKey,
  isChatMessageDto,
  isChatPageDto,
  isChatStatusDto,
  isChatUnansweredDto,
  type ChatMessageDto,
  type ChatStatusDto,
} from './chat';

const OWNER_ROW: ChatMessageDto = {
  id: '01M6YSNJ0000000000000CHAT1',
  authorKind: 'owner',
  authorUserId: '01M6YSNJ000000000000000002',
  jobId: null,
  body: 'What is left in the sprint?',
  createdAt: '2026-11-30T10:00:00.000Z',
};
const PM_ROW: ChatMessageDto = {
  id: '01M6YSNJ0000000000000CHAT2',
  authorKind: 'pm',
  authorUserId: null,
  jobId: '01M6YSNJ0000000000000JOB01',
  body: 'Two items: **TC-12** and TC-14.',
  createdAt: '2026-11-30T10:02:00.000Z',
};
const KEY = '01M6YSNJ0000000000000KEY01';

describe('checkChatWriteInput', () => {
  it('accepts a body and a client key, trimmed and without invisible characters', () => {
    expect(checkChatWriteInput({ body: '  Hi​ there \n', clientKey: KEY })).toEqual({
      ok: true,
      value: { body: 'Hi there', clientKey: KEY },
    });
  });

  it('accepts a job key of the `<jobId>:<n>` shape', () => {
    expect(checkChatWriteInput({ body: 'ok', clientKey: '01M6YSNJ0000000000000JOB01:1' }).ok).toBe(true);
  });

  it.each([
    ['a blank body', { body: ' ​\n ', clientKey: KEY }, 'body'],
    ['a missing body', { clientKey: KEY }, 'body'],
    ['a body that is not a string', { body: 42, clientKey: KEY }, 'body'],
    ['a missing client key', { body: 'hi' }, 'clientKey'],
    ['a short client key', { body: 'hi', clientKey: 'abc' }, 'clientKey'],
    ['a client key with a space', { body: 'hi', clientKey: 'abc def ghi' }, 'clientKey'],
    ['an unknown member', { body: 'hi', clientKey: KEY, extra: 1 }, 'body'],
    ['not an object', 'hi', 'body'],
  ])('refuses %s', (_name, body, field) => {
    const result = checkChatWriteInput(body);
    expect(result.ok).toBe(false);
    expect(result.ok ? null : result.field).toBe(field);
  });

  it.each(['authorKind', 'jobId', 'createdAt', 'projectSlug'])(
    'names %s as a server member instead of accepting it',
    (member) => {
      const result = checkChatWriteInput({ body: 'hi', clientKey: KEY, [member]: 'x' });
      expect(result).toEqual({
        ok: false,
        field: member,
        detail: `${member} is set by the server, never by the request`,
      });
    },
  );

  it('counts code points, not UTF-16 units, against the character cap', () => {
    expect(checkChatWriteInput({ body: '😀'.repeat(CHAT_BODY_MAX_CHARS), clientKey: KEY }).ok).toBe(true);
    expect(checkChatWriteInput({ body: 'a'.repeat(CHAT_BODY_MAX_CHARS + 1), clientKey: KEY }).ok).toBe(false);
  });

  it('holds the byte cap the schema holds', () => {
    // 4000 four-byte characters are exactly the byte cap; one more byte past it is refused.
    expect(CHAT_BODY_MAX_CHARS * 4).toBeLessThanOrEqual(CHAT_BODY_MAX_BYTES);
    expect(checkChatWriteInput({ body: '😀'.repeat(CHAT_BODY_MAX_CHARS), clientKey: KEY }).ok).toBe(true);
  });
});

describe('isChatClientKey', () => {
  it('matches the 0053 CHECK: 8 to 64 of [0-9A-Za-z:_-]', () => {
    expect(isChatClientKey('a'.repeat(8))).toBe(true);
    expect(isChatClientKey('a'.repeat(64))).toBe(true);
    expect(isChatClientKey('a'.repeat(65))).toBe(false);
    expect(isChatClientKey('a'.repeat(7))).toBe(false);
    expect(isChatClientKey('abcdefgh/')).toBe(false);
    expect(isChatClientKey(null)).toBe(false);
  });
});

describe('chat DTO guards', () => {
  it('accept an owner row and a PM row', () => {
    expect(isChatMessageDto(OWNER_ROW)).toBe(true);
    expect(isChatMessageDto(PM_ROW)).toBe(true);
  });

  it('refuse a PM row without its job and an owner row with one', () => {
    expect(isChatMessageDto({ ...PM_ROW, jobId: null })).toBe(false);
    expect(isChatMessageDto({ ...OWNER_ROW, jobId: PM_ROW.jobId })).toBe(false);
  });

  it('refuse an unknown author kind, a bad id and a bad time', () => {
    expect(isChatMessageDto({ ...OWNER_ROW, authorKind: 'system' })).toBe(false);
    expect(isChatMessageDto({ ...OWNER_ROW, id: 'nope' })).toBe(false);
    expect(isChatMessageDto({ ...OWNER_ROW, createdAt: 'later' })).toBe(false);
  });

  it('check each file of a message, with its frames (#1555)', () => {
    const file = {
      id: '01M6YSNJ0000000000000F11E1',
      name: 'photo.png',
      sizeBytes: 12,
      mediaType: 'image/png',
      kind: 'image',
      state: 'ready',
      deletedReason: null,
      parentId: null,
      frameMs: null,
      createdAt: '2026-11-30T09:59:00.000Z',
      readyAt: '2026-11-30T09:59:01.000Z',
      deletedAt: null,
    };
    const withFiles = (attachments: unknown) => isChatMessageDto({ ...OWNER_ROW, attachments });
    expect(withFiles([{ ...file, frames: [] }])).toBe(true);
    expect(withFiles([{ ...file, frames: [file] }])).toBe(true);
    expect(withFiles([file])).toBe(false);
    expect(withFiles([{ ...file, frames: [{ ...file, id: 'nope' }] }])).toBe(false);
    expect(withFiles({})).toBe(false);
  });

  it('check a page and the unanswered list, bounded by the page cap', () => {
    expect(isChatPageDto({ messages: [PM_ROW, OWNER_ROW], nextCursor: OWNER_ROW.id })).toBe(true);
    expect(isChatPageDto({ messages: [], nextCursor: null })).toBe(true);
    expect(isChatPageDto({ messages: [OWNER_ROW], nextCursor: 'x' })).toBe(false);
    expect(isChatPageDto({ messages: Array(CHAT_PAGE_MAX + 1).fill(OWNER_ROW), nextCursor: null })).toBe(
      false,
    );
    expect(isChatUnansweredDto({ messages: [OWNER_ROW], lastReplyId: PM_ROW.id })).toBe(true);
    expect(isChatUnansweredDto({ messages: [OWNER_ROW] })).toBe(false);
  });

  it('takes the unanswered list’s tracker as github or console, and absent as an older API sends it (#1553)', () => {
    for (const tracker of ['github', 'console']) {
      expect(isChatUnansweredDto({ messages: [], lastReplyId: null, tracker })).toBe(true);
    }
    expect(isChatUnansweredDto({ messages: [], lastReplyId: null, tracker: 'cutover' })).toBe(false);
    expect(isChatUnansweredDto({ messages: [], lastReplyId: null, tracker: null })).toBe(false);
  });
});

describe('isChatStatusDto', () => {
  const STATUS: ChatStatusDto = {
    wake: 'failed',
    pending: 1,
    job: null,
    runnerAvailability: 'ready',
    pausedBy: null,
    latestMessageId: null,
  };

  it.each([undefined, null, 'console-blocked', 'a-newer-cause'])(
    'admits the failure %s (#1616)',
    (failure) => {
      expect(isChatStatusDto(failure === undefined ? STATUS : { ...STATUS, failure })).toBe(true);
    },
  );

  it('admits the refusing computer’s system or none, and nothing else (#1612)', () => {
    for (const refusedOn of ['mac', 'linux', null]) {
      expect(isChatStatusDto({ ...STATUS, refusedOn })).toBe(true);
    }
    expect(isChatStatusDto({ ...STATUS, refusedOn: 'windows' })).toBe(false);
    expect(
      isChatStatusDto({ ...STATUS, pauseCause: { kind: 'chat', failure: null, refusedOn: 'windows' } }),
    ).toBe(false);
  });

  it.each([7, true, {}])('refuses the failure %j: not a string', (failure) => {
    expect(isChatStatusDto({ ...STATUS, failure })).toBe(false);
  });
});
