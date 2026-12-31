import type { ChatActionDto, ChatDecisionCardDto, ChatMessageDto, ChatStatusDto } from '@shared/contracts';

/** Fixed ids for specs and stories: ULIDs, so the contracts guards accept them; ascending as the thread is. */
export const CHAT_FIXTURE_IDS = {
  first: '01M6YSNJ00000000000000C001',
  second: '01M6YSNJ00000000000000C002',
  third: '01M6YSNJ00000000000000C003',
  fourth: '01M6YSNJ00000000000000C004',
  job: '01M6YSNJ00000000000000J001',
  owner: '01M6YSNJ00000000000000W001',
  action: '01M6YSNJ00000000000000A001',
  otherAction: '01M6YSNJ00000000000000A002',
} as const;

/** An owner message of team-console; override what a case needs. */
export function ownerMessageFixture(overrides: Partial<ChatMessageDto> = {}): ChatMessageDto {
  return {
    id: CHAT_FIXTURE_IDS.first,
    authorKind: 'owner',
    authorUserId: CHAT_FIXTURE_IDS.owner,
    jobId: null,
    body: 'What is new?',
    createdAt: '2026-11-30T10:41:00.000Z',
    ...overrides,
  };
}

/** The PM's reply, written by the project's chat job. */
export function pmMessageFixture(overrides: Partial<ChatMessageDto> = {}): ChatMessageDto {
  return {
    id: CHAT_FIXTURE_IDS.second,
    authorKind: 'pm',
    authorUserId: null,
    jobId: CHAT_FIXTURE_IDS.job,
    body: 'Sprint 03 is on track: **7 of 9** items done.\n\n- #88 waits for review\n- #91 is in QA',
    createdAt: '2026-11-30T10:42:00.000Z',
    ...overrides,
  };
}

/** Nothing waits for the PM, a runner is ready, the team runs. */
export function chatStatusFixture(overrides: Partial<ChatStatusDto> = {}): ChatStatusDto {
  return {
    wake: 'idle',
    pending: 0,
    job: null,
    runnerAvailability: 'ready',
    pausedBy: null,
    latestMessageId: CHAT_FIXTURE_IDS.second,
    ...overrides,
  };
}

/**
 * A proposal to create a task, carried by the PM reply `second` and authorised by the owner message `first`; open for
 * the usual 30 minutes from 10:42. Override what a case needs.
 */
export function chatActionFixture(overrides: Partial<ChatActionDto> = {}): ChatActionDto {
  return {
    id: CHAT_FIXTURE_IDS.action,
    kind: 'item.create',
    target: {},
    change: { kind: 'feature', severity: 'medium' },
    text: { title: 'Export the board to CSV', body: 'As the owner I download the board as CSV.' },
    state: 'proposed',
    confirmWith: 'word',
    link: null,
    authorisedBy: CHAT_FIXTURE_IDS.first,
    messageId: CHAT_FIXTURE_IDS.second,
    jobId: CHAT_FIXTURE_IDS.job,
    matchedWord: null,
    confirmedByMessageId: null,
    createdAt: '2026-11-30T10:42:00.000Z',
    expiresAt: '2026-11-30T11:12:00.000Z',
    endedAt: null,
    changedAt: '2026-11-30T10:42:00.000Z',
    ...overrides,
  };
}

/** What a decision card on TC-12 decides: a plain approve, which releases the task's text to the team. */
export function chatDecisionCardFixture(overrides: Partial<ChatDecisionCardDto> = {}): ChatDecisionCardDto {
  return {
    itemKey: 'TC-12',
    title: 'Export the board to CSV',
    section: null,
    isPlainApprove: true,
    ask: null,
    questions: [],
    reason: null,
    itemBody: 'As the owner I download the board as CSV.',
    ...overrides,
  };
}

/** An open card with one of the owner's decisions on TC-12 (#1553 slice 4). */
export function chatDecisionFixture(overrides: Partial<ChatActionDto> = {}): ChatActionDto {
  return chatActionFixture({
    kind: 'decision.approve',
    target: { item: 12 },
    change: {},
    text: null,
    link: { itemKey: 'TC-12' },
    decision: chatDecisionCardFixture(),
    ...overrides,
  });
}
