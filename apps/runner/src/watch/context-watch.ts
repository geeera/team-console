import { MODEL_ALLOW_LIST } from '@shared/contracts';
import type { StreamLine } from '../claude/stream-json';

/**
 * How full a session's context is (#1320 S1, architect note §2 decision 4, §3.1). Pure: the session loop feeds it each
 * parsed stream line. The fill is the newest main-loop request's prompt size; the CLI reports the model's window only
 * at the end of a run, so the limit is the configured threshold capped by a small table of known windows.
 */

/** Share of a known window the limit may reach: the handoff must land before the CLI's own compaction does. */
export const WINDOW_SHARE = 0.75;
/** `near-limit` from this share of the limit; back to `ok` only below `NEAR_LIMIT_CLEAR`, so it does not flicker. */
export const NEAR_LIMIT_SHARE = 0.8;
export const NEAR_LIMIT_CLEAR = 0.7;

const NATIVE_MILLION = 1_000_000;
const SMALL_WINDOW = 200_000;
/** The allow-list's 200K family; every other pinned model has the native 1M window. */
const SMALL_WINDOW_MODEL = /^claude-haiku-4-/;

/** The window of a pinned model (`MODEL_ALLOW_LIST`), `null` for any other id. */
export function knownContextWindowOf(model: string): number | null {
  if (!(MODEL_ALLOW_LIST as readonly string[]).includes(model)) {
    return null;
  }
  return SMALL_WINDOW_MODEL.test(model) ? SMALL_WINDOW : NATIVE_MILLION;
}

/** `min(configured, 75 % of the known window)`; an unknown model keeps the configured value. */
export function contextLimitOf(model: string, configured: number): number {
  const window = knownContextWindowOf(model);
  return window === null ? configured : Math.min(configured, Math.floor(window * WINDOW_SHARE));
}

export type ContextLevel = 'ok' | 'near-limit' | 'over-limit';

export interface ContextState {
  readonly tokens: number;
  readonly limit: number;
  readonly level: ContextLevel;
  /** The newest counted message id: parallel tool calls repeat it and are counted once. */
  readonly messageId: string | null;
  readonly compactions: number;
  /** The highest fill this session reached. */
  readonly maxTokens: number;
}

export const initialContextState = (limit: number): ContextState => ({
  tokens: 0,
  limit,
  level: 'ok',
  messageId: null,
  compactions: 0,
  maxTokens: 0,
});

function levelOf(previous: ContextLevel, tokens: number, limit: number): ContextLevel {
  if (tokens >= limit) {
    return 'over-limit';
  }
  if (tokens >= limit * NEAR_LIMIT_SHARE) {
    return 'near-limit';
  }
  // Hysteresis: a level at or above near-limit clears only well below it.
  return previous !== 'ok' && tokens >= limit * NEAR_LIMIT_CLEAR ? 'near-limit' : 'ok';
}

/** The next state after one line; the same object when the line says nothing about the context. */
export function contextStateOf(
  previous: ContextState,
  line: Pick<StreamLine, 'usage' | 'compaction'>,
): ContextState {
  let next = previous;
  if (line.compaction !== null) {
    // A compaction is counted; the fill it leaves shows on the next request's usage.
    next = { ...next, compactions: next.compactions + 1 };
  }
  const usage = line.usage;
  if (usage !== null && (usage.messageId === null || usage.messageId !== next.messageId)) {
    next = {
      ...next,
      tokens: usage.contextTokens,
      messageId: usage.messageId,
      level: levelOf(next.level, usage.contextTokens, next.limit),
      maxTokens: Math.max(next.maxTokens, usage.contextTokens),
    };
  }
  return next;
}
