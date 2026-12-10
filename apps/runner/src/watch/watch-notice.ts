import type { JobEventInput } from '@shared/contracts';
import type { CompactionTrigger } from '../claude/stream-json';
import type { StallReason } from './stall-watch';

/**
 * The watchers' `notice` payloads (#1320 S1 and S2, architect note §5): fixed keys, numbers and enum strings only, so the run
 * log says what the watcher did without carrying a prompt, a handoff or anything a session wrote.
 */
export type WatchNotice =
  | { readonly watch: 'context'; readonly tokens: number; readonly limit: number }
  | { readonly watch: 'compaction'; readonly trigger: CompactionTrigger; readonly preTokens: number | null }
  | {
      readonly watch: 'handoff';
      readonly outcome: 'session' | 'fallback';
      readonly bytes: number;
      readonly tokens: number;
    }
  | { readonly watch: 'restart'; readonly n: number; readonly sessions: number }
  | { readonly watch: 'restart-cap'; readonly n: number }
  /** Over the limit with no way to resume: the backend cannot (`container`, D6) or the stream named no session. */
  | { readonly watch: 'restart-unavailable'; readonly reason: 'backend' | 'session-id' }
  /** A live session printed nothing for `seconds` (S2). */
  | { readonly watch: 'silent'; readonly seconds: number }
  /** The `n`th nudge of the job, resumed after `backoffSeconds` (0 after a silence kill). */
  | {
      readonly watch: 'nudge';
      readonly n: number;
      readonly reason: StallReason;
      readonly backoffSeconds: number;
    }
  /** The job ends and waits for the owner: its nudges are spent, or it could not be nudged at all. */
  | { readonly watch: 'escalated'; readonly reason: StallReason; readonly nudges: number };

/** A context notice every this many tokens of fill. */
export const CONTEXT_NOTICE_STEP = 50_000;

const WARN: ReadonlySet<WatchNotice['watch']> = new Set([
  'restart-cap',
  'restart-unavailable',
  'silent',
  'escalated',
]);

export function watchEventOf(notice: WatchNotice): JobEventInput {
  const level =
    WARN.has(notice.watch) || (notice.watch === 'handoff' && notice.outcome === 'fallback') ? 'warn' : 'info';
  return { level, kind: 'notice', payload: { ...notice } };
}
