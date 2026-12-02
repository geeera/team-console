import type { ChatMessageDto, ChatStatusDto } from '@shared/contracts';

/** Fixed ids for specs and stories: ULIDs, so the contracts guards accept them; ascending as the thread is. */
export const CHAT_FIXTURE_IDS = {
  first: '01M6YSNJ00000000000000C001',
  second: '01M6YSNJ00000000000000C002',
  third: '01M6YSNJ00000000000000C003',
  fourth: '01M6YSNJ00000000000000C004',
  job: '01M6YSNJ00000000000000J001',
  owner: '01M6YSNJ00000000000000W001',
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
