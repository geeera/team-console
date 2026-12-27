import { chatStatusFixture } from '@console/entities/chat';
import type { ChatStatusDto } from '@shared/contracts';
import { chatElapsedOf, chatTurnPhaseOf, nextChatTurnClock, type ChatTurnClock } from './chat-turn';
import type { ChatWakeView } from './chat-wake-line';

const JOB_A = '01JA0000000000000000000000';
const JOB_B = '01JB0000000000000000000000';

const status = (wake: ChatStatusDto['wake'], jobId: string | null = JOB_A): ChatStatusDto =>
  chatStatusFixture({ wake, pending: 1, job: jobId === null ? null : { id: jobId, state: 'queued' } });

describe('nextChatTurnClock (#1644)', () => {
  it('starts counting when it sees the job it saw queued begin to run: the count is the turn’s own', () => {
    const queued = nextChatTurnClock(null, status('queued'), 1_000);
    expect(queued).toEqual({ jobId: JOB_A, runningSince: null, sawStart: true });
    const running = nextChatTurnClock(queued, status('running'), 4_000);
    expect(running).toEqual({ jobId: JOB_A, runningSince: 4_000, sawStart: true });
    // Later reads of the same running job keep the first sighting.
    expect(nextChatTurnClock(running, status('running'), 9_000)).toBe(running);
  });

  it('counts a turn already running on first sight from then, marked as a lower bound (a reload)', () => {
    expect(nextChatTurnClock(null, status('running'), 5_000)).toEqual({
      jobId: JOB_A,
      runningSince: 5_000,
      sawStart: false,
    });
  });

  it('starts over for another job, and keeps its clock while no status has been read', () => {
    const first: ChatTurnClock = { jobId: JOB_A, runningSince: 1_000, sawStart: true };
    expect(nextChatTurnClock(first, null, 2_000)).toBe(first);
    expect(nextChatTurnClock(first, status('queued', JOB_B), 2_000)).toEqual({
      jobId: JOB_B,
      runningSince: null,
      sawStart: true,
    });
  });
});

describe('chatElapsedOf (#1644)', () => {
  const clock = (runningSince: number | null, sawStart = true): ChatTurnClock => ({
    jobId: JOB_A,
    runningSince,
    sawStart,
  });

  it('words seconds under a minute, then minutes and seconds', () => {
    expect(chatElapsedOf(clock(0), 12_400)).toEqual({
      key: 'chat.turn.seconds',
      params: { s: 12, m: 0 },
      atLeast: false,
    });
    expect(chatElapsedOf(clock(0), 125_000)).toEqual({
      key: 'chat.turn.minutes',
      params: { s: 5, m: 2 },
      atLeast: false,
    });
  });

  it('is a lower bound for a turn it did not see start, never negative, and nothing before the turn runs', () => {
    expect(chatElapsedOf(clock(10_000, false), 9_000)).toMatchObject({
      params: { s: 0, m: 0 },
      atLeast: true,
    });
    expect(chatElapsedOf(clock(null), 9_000)).toBeNull();
    expect(chatElapsedOf(null, 9_000)).toBeNull();
  });
});

describe('chatTurnPhaseOf (#1644)', () => {
  it.each<[ChatWakeView, string]>([
    ['none', 'none'],
    ['queued', 'queued'],
    ['typing', 'working'],
    ['no-answer', 'failed'],
    ['console-blocked', 'failed'],
    ['wake-failed', 'failed'],
    ['runner-offline', 'waiting'],
    ['runner-paused', 'waiting'],
    ['runner-none', 'waiting'],
    ['runner-limited', 'waiting'],
    ['team-paused', 'waiting'],
    ['budget', 'waiting'],
    ['failure-streak', 'waiting'],
    ['role-disabled', 'waiting'],
  ])('tells %s as %s', (view, phase) => {
    expect(chatTurnPhaseOf(false, view)).toBe(phase);
  });

  it('tells a send on its way before anything the status says', () => {
    expect(chatTurnPhaseOf(true, 'typing')).toBe('sending');
  });
});
