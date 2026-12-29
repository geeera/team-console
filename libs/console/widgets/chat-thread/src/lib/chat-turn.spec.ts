import { chatStatusFixture } from '@console/entities/chat';
import type { ChatStatusDto } from '@shared/contracts';
import {
  CHAT_TURN_READ_GAP_MS,
  CHAT_TURN_UNTOLD,
  chatElapsedOf,
  chatTurnPhaseOf,
  closeChatTurn,
  narrateChatTurn,
  nextChatTurnClock,
  type ChatTurnClock,
  type ChatTurnNarration,
  type ChatTurnPhase,
} from './chat-turn';
import type { ChatWakeView } from './chat-wake-line';

const JOB_A = '01JA0000000000000000000000';
const JOB_B = '01JB0000000000000000000000';

const status = (wake: ChatStatusDto['wake'], jobId: string | null = JOB_A): ChatStatusDto =>
  chatStatusFixture({ wake, pending: 1, job: jobId === null ? null : { id: jobId, state: 'queued' } });

describe('nextChatTurnClock (#1644)', () => {
  it('starts counting when it sees the job it saw queued begin to run: the count is the turn’s own', () => {
    const queued = nextChatTurnClock(null, status('queued'), 1_000);
    expect(queued).toEqual({ jobId: JOB_A, runningSince: null, sawStart: true, seenAt: 1_000 });
    const running = nextChatTurnClock(queued, status('running'), 4_000);
    expect(running).toEqual({ jobId: JOB_A, runningSince: 4_000, sawStart: true, seenAt: 4_000 });
    // Later reads of the same running job keep the first sighting.
    expect(nextChatTurnClock(running, status('running'), 9_000)).toMatchObject({
      runningSince: 4_000,
      sawStart: true,
    });
  });

  it('counts a turn already running on first sight from then, marked as a lower bound (a reload)', () => {
    expect(nextChatTurnClock(null, status('running'), 5_000)).toEqual({
      jobId: JOB_A,
      runningSince: 5_000,
      sawStart: false,
      seenAt: 5_000,
    });
  });

  it('marks a run first seen after a gap in reading as a lower bound (a hidden tab)', () => {
    const queued = nextChatTurnClock(null, status('queued'), 1_000);
    const seenLate = nextChatTurnClock(queued, status('running'), 1_000 + CHAT_TURN_READ_GAP_MS + 1);
    expect(seenLate).toMatchObject({ runningSince: 1_000 + CHAT_TURN_READ_GAP_MS + 1, sawStart: false });
    // A wait read across the same gap missed nothing: the run after it is still the turn's own.
    const stillQueued = nextChatTurnClock(queued, status('queued'), 1_000 + CHAT_TURN_READ_GAP_MS + 1);
    expect(nextChatTurnClock(stillQueued, status('running'), 2_000 + CHAT_TURN_READ_GAP_MS)).toMatchObject({
      sawStart: true,
    });
  });

  it('counts afresh when the job goes back to the queue and runs again', () => {
    const queued = nextChatTurnClock(null, status('queued'), 1_000);
    const running = nextChatTurnClock(queued, status('running'), 2_000);
    const requeued = nextChatTurnClock(running, status('queued'), 3_000);
    expect(requeued).toMatchObject({ runningSince: null, sawStart: true });
    expect(nextChatTurnClock(requeued, status('running'), 9_000)).toMatchObject({
      runningSince: 9_000,
      sawStart: true,
    });
  });

  it('starts over for another job, and keeps its clock while no status has been read', () => {
    const first: ChatTurnClock = { jobId: JOB_A, runningSince: 1_000, sawStart: true, seenAt: 1_000 };
    expect(nextChatTurnClock(first, null, 2_000)).toBe(first);
    expect(nextChatTurnClock(first, status('queued', JOB_B), 2_000)).toEqual({
      jobId: JOB_B,
      runningSince: null,
      sawStart: true,
      seenAt: 2_000,
    });
  });
});

describe('chatElapsedOf (#1644)', () => {
  const clock = (runningSince: number | null, sawStart = true): ChatTurnClock => ({
    jobId: JOB_A,
    runningSince,
    sawStart,
    seenAt: 0,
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
    ['account-stopped', 'waiting'],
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

describe('narrateChatTurn (#1644)', () => {
  /** Runs `phases` from a thread on screen and answers what was said, in order. */
  function said(phases: readonly (ChatTurnPhase | 'answered' | null)[]): string[] {
    let narration: ChatTurnNarration = CHAT_TURN_UNTOLD;
    const out: string[] = [];
    for (const phase of phases) {
      if (phase === 'answered') {
        narration = closeChatTurn(narration);
        continue;
      }
      const { next, say } = narrateChatTurn(narration, phase);
      narration = next;
      if (say !== null) {
        out.push(say);
      }
    }
    return out;
  }

  it('stays quiet when the job is still running a read after its answer, and tells the turn that follows', () => {
    expect(said(['queued', 'working', 'answered', 'working', 'working', 'none'])).toEqual(['working']);
    expect(said(['queued', 'working', 'answered', 'working', 'queued', 'working'])).toEqual([
      'working',
      'queued',
      'working',
    ]);
  });

  it('says nothing of the phase the thread opens in', () => {
    expect(said(['working'])).toEqual([]);
  });

  it('says nothing for a status read that did not answer, nor again once reads come back', () => {
    expect(said(['working', null, 'working'])).toEqual([]);
    expect(said(['queued', null, 'working'])).toEqual(['working']);
  });

  it('says a send, but «working» only once around it (a second message, a retried row)', () => {
    expect(said(['working', 'sending', 'working'])).toEqual(['sending']);
    expect(said(['working', 'sending', 'none'])).toEqual(['sending']);
  });

  it('does not repeat the composer’s «sent» with «queued»; a delay after it is news', () => {
    expect(said(['none', 'sending', 'queued', 'working'])).toEqual(['sending', 'working']);
    expect(said(['none', 'sending', 'waiting'])).toEqual(['sending', 'waiting']);
  });

  it('tells a new turn after an answer, though the last one also worked', () => {
    expect(said(['queued', 'working', 'answered', 'sending', 'queued', 'working'])).toEqual([
      'working',
      'sending',
      'working',
    ]);
  });

  it('tells a failed turn, and Retry queueing it again', () => {
    expect(said(['working', 'failed', 'none', 'queued'])).toEqual(['failed', 'queued']);
  });
});
