import type { JobKind } from '@shared/contracts';
import { stepNextLineOf } from '../claude/step-next';

/**
 * Whether a session stalled (#1320 S2, architect note §3.2). Pure: the session loop asks it when a process exits and
 * whenever its silence timer fires. Two signals: a turn that ended without the job's final report line, and a live
 * process that printed nothing for too long. Both are answered with at most `maxNudges` nudges per job, then the job
 * escalates to the owner.
 */

export type StallDecision = 'none' | 'notice-silent' | 'kill-and-nudge' | 'nudge' | 'escalate';

/** Why a nudge or an escalation happened; also the `reason` of their notices. */
export type StallReason = 'no-marker' | 'silent';

/** The final message of a job kind that has a machine-checkable last line; kinds without a row are never judged. */
export const FINAL_MARKERS: Partial<Record<JobKind, (text: string) => boolean>> = {
  orchestrate: (text) => stepNextLineOf(text) !== null,
};

/**
 * The waits before the first and the second nudge after a turn without its marker: the usual reason is "CI is still
 * running", which needs time; the job's `maxMinutes` clock still bounds them. A later nudge (`maxNudges` up to 4) waits
 * the last one.
 */
export const NUDGE_BACKOFF_MINUTES: readonly number[] = [2, 5];

export function nudgeBackoffMsOf(nudge: number): number {
  const minutes = NUDGE_BACKOFF_MINUTES[Math.min(Math.max(nudge, 1), NUDGE_BACKOFF_MINUTES.length) - 1] ?? 0;
  return minutes * 60_000;
}

export interface StallSettings {
  readonly silentMinutes: number;
  readonly stallMinutes: number;
  readonly maxNudges: number;
}

export interface StallInput {
  readonly kind: string;
  /** Whether the process has exited (by itself: the loop judges a kill of its own on its own). */
  readonly exited: boolean;
  /** The process's `result`, `null` before one was printed. */
  readonly result: { readonly isError: boolean; readonly text: string } | null;
  /** When the process printed its last stream line (or started), epoch ms. */
  readonly lastLineAt: number;
  readonly now: number;
  /** Nudges the job has had so far. */
  readonly nudges: number;
  /** Whether this silence was already reported. */
  readonly silentNoticed: boolean;
  readonly settings: StallSettings;
}

const hasFinalMarker = (kind: string, text: string): boolean => {
  const marker = Object.hasOwn(FINAL_MARKERS, kind) ? FINAL_MARKERS[kind as JobKind] : undefined;
  return marker === undefined || marker(text);
};

export function stallDecisionOf(input: StallInput): StallDecision {
  const { settings } = input;
  const canNudge = input.nudges < settings.maxNudges;
  if (input.exited) {
    // An error or a crash is a failure the finish reports, not a stall; a kind with no marker row is never judged.
    if (input.result === null || input.result.isError || hasFinalMarker(input.kind, input.result.text)) {
      return 'none';
    }
    return canNudge ? 'nudge' : 'escalate';
  }
  // A turn that printed its result and still runs waits on background work (the CLI's own bounded wait): not silence.
  if (input.result !== null) {
    return 'none';
  }
  const silentMs = input.now - input.lastLineAt;
  if (silentMs >= settings.stallMinutes * 60_000) {
    return canNudge ? 'kill-and-nudge' : 'escalate';
  }
  if (silentMs >= settings.silentMinutes * 60_000 && !input.silentNoticed) {
    return 'notice-silent';
  }
  return 'none';
}

/** How long until the next threshold of a live, silent process can be crossed; the loop's timer waits this long. */
export function nextSilenceCheckMsOf(
  input: Pick<StallInput, 'lastLineAt' | 'now' | 'silentNoticed' | 'settings'>,
): number {
  const threshold =
    (input.silentNoticed ? input.settings.stallMinutes : input.settings.silentMinutes) * 60_000;
  // At least a second, so a clock that went backwards cannot spin the timer.
  return Math.max(1_000, threshold - (input.now - input.lastLineAt));
}
