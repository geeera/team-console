import { CHAT_LIVE_POLL_MS } from '@console/entities/chat';
import type { ChatStatusDto } from '@shared/contracts';
import type { ChatWakeView } from './chat-wake-line';

/**
 * How long the PM has been on the owner's message (#1644, design 1618 §Motion: «the seconds count»). The status carries
 * no start time, so the clock starts when this client first sees the turn `running`. `sawStart` says whether the count
 * is the turn's own: this client saw the same job waiting, read by read, until it ran. A turn already running when the
 * page opened (a reload, a return to the chat), or first seen running after a gap in reading (a hidden tab), counts
 * from that sight and is worded «at least».
 */
export interface ChatTurnClock {
  /** The status's job; `null` when the status names none. */
  readonly jobId: string | null;
  /** `Date.now()` when this client first saw the job running; `null` while it has not run yet. */
  readonly runningSince: number | null;
  readonly sawStart: boolean;
  /** `Date.now()` of the read this clock last took in. */
  readonly seenAt: number;
}

/** Reads further apart than this missed one at least: a turn that started between them started unseen. */
export const CHAT_TURN_READ_GAP_MS = 2 * CHAT_LIVE_POLL_MS;

export function nextChatTurnClock(
  previous: ChatTurnClock | null,
  status: ChatStatusDto | null,
  now: number,
): ChatTurnClock | null {
  if (status === null) {
    return previous;
  }
  const jobId = status.job?.id ?? null;
  const isRunning = status.wake === 'running';
  if (previous === null || previous.jobId !== jobId) {
    return { jobId, runningSince: isRunning ? now : null, sawStart: !isRunning, seenAt: now };
  }
  const isSeamless = now - previous.seenAt <= CHAT_TURN_READ_GAP_MS;
  if (isRunning && previous.runningSince === null) {
    return { jobId, runningSince: now, sawStart: previous.sawStart && isSeamless, seenAt: now };
  }
  if (!isRunning && previous.runningSince !== null) {
    // Back in the queue: the next run counts afresh, and this client sees it wait.
    return { jobId, runningSince: null, sawStart: true, seenAt: now };
  }
  return { ...previous, seenAt: now };
}

/** The count as words: which key, with what numbers, and whether it is a lower bound. */
export interface ChatElapsed {
  readonly key: 'chat.turn.seconds' | 'chat.turn.minutes';
  readonly params: { readonly s: number; readonly m: number };
  readonly atLeast: boolean;
}

export function chatElapsedOf(clock: ChatTurnClock | null, now: number): ChatElapsed | null {
  if (clock === null || clock.runningSince === null) {
    return null;
  }
  const total = Math.max(0, Math.floor((now - clock.runningSince) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return {
    key: m === 0 ? 'chat.turn.seconds' : 'chat.turn.minutes',
    params: { s, m },
    atLeast: !clock.sawStart,
  };
}

/**
 * The state of the owner's turn a screen reader is told about (#1644): one polite message each time this changes,
 * never the seconds. `answered` and `new-reply` are events of the thread, not of the status, and join it there.
 */
export type ChatTurnPhase = 'none' | 'sending' | 'queued' | 'waiting' | 'working' | 'failed';

export function chatTurnPhaseOf(isSending: boolean, view: ChatWakeView): ChatTurnPhase {
  if (isSending) {
    return 'sending';
  }
  switch (view) {
    case 'none':
      return 'none';
    case 'queued':
      return 'queued';
    case 'typing':
      return 'working';
    case 'no-answer':
    case 'console-blocked':
    case 'launch-refused':
    case 'wake-failed':
      return 'failed';
    case 'account-stopped':
    case 'runner-offline':
    case 'runner-paused':
    case 'runner-none':
    case 'runner-limited':
    case 'team-paused':
    case 'budget':
    case 'failure-streak':
    case 'role-disabled':
      return 'waiting';
  }
}

/**
 * What the polite region has told of the turn (#1644): `told` is the last phase it said or took as known, `last` the
 * phase seen most recently, a send on its way included. Both `null` until the thread is on screen.
 */
export interface ChatTurnNarration {
  readonly told: ChatTurnPhase | null;
  readonly last: ChatTurnPhase | null;
}

export const CHAT_TURN_UNTOLD: ChatTurnNarration = { told: null, last: null };

/**
 * The next narration for `phase`, and what to say, if anything. `phase` is `null` when nothing is known of the turn
 * (a status read that did not answer): nothing is said and nothing forgotten. The phase the thread opens in is on
 * screen already. A send on its way is said, but does not replace the phase told, so working → sending → working says
 * «working» once. The phase seen last is never said again: a job still running a read after its answer is no new turn.
 * Queued right after the owner's own send is not said again: the composer has just said «sent».
 */
export function narrateChatTurn(
  narration: ChatTurnNarration,
  phase: ChatTurnPhase | null,
): { readonly next: ChatTurnNarration; readonly say: ChatTurnPhase | null } {
  if (phase === null) {
    return { next: narration, say: null };
  }
  if (narration.last === null) {
    return { next: { told: phase === 'sending' ? null : phase, last: phase }, say: null };
  }
  const last = narration.last;
  if (phase === 'sending') {
    return { next: { ...narration, last: phase }, say: last === 'sending' ? null : 'sending' };
  }
  if (
    phase === 'none' ||
    phase === last ||
    phase === narration.told ||
    (last === 'sending' && phase === 'queued')
  ) {
    return { next: { told: phase, last: phase }, say: null };
  }
  return { next: { told: phase, last: phase }, say: phase };
}

/** After an answer the turn is over: the next one is news, whatever the last told phase was. */
export function closeChatTurn(narration: ChatTurnNarration): ChatTurnNarration {
  return narration.last === null ? narration : { told: 'none', last: narration.last };
}

/** What the thread's one polite region says, by phase or event. */
export type ChatAnnouncement = Exclude<ChatTurnPhase, 'none'> | 'answered' | 'new-reply';

export const CHAT_ANNOUNCEMENT_KEYS: Readonly<Record<ChatAnnouncement, string>> = {
  sending: 'chat.live.sending',
  queued: 'chat.live.queued',
  waiting: 'chat.live.waiting',
  working: 'chat.live.working',
  failed: 'chat.live.failed',
  answered: 'chat.live.answered',
  'new-reply': 'chat.live.newReply',
};
