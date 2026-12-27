import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { chatFailureKeyOf, type ChatFailure } from '@console/entities/chat';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Spinner } from '@console/shared/ui';
import { isChatTurnFailure, TEAM_FAILURE_STREAK_PAUSE, type ChatStatusDto } from '@shared/contracts';

/** The runners' pause as the owner's line words it (#571): the reason and a local time; `null` when not known. */
export interface ChatPauseLine {
  readonly reason: string;
  readonly time: string;
}

/** Where the owner connects a runner when none serves the project (`jobs.none.open`). */
export const CHAT_RUNNERS_URL = '/settings/runners';

/**
 * What the one line under the last message says (the #17 copy check, S1–S9):
 * - `typing` — the PM is answering (the only state with a spinner);
 * - `queued` — a runner is ready, the job waits its turn;
 * - `account-stopped` — all work of the account is stopped (#1559): the message is kept until the resume;
 * - `runner-offline` | `runner-paused` | `runner-none` — why the queued job may wait long;
 * - `runner-limited` — every eligible runner waits for a Claude limit to reset (#1326 §4.4);
 * - `team-paused` | `budget` | `failure-streak` — the team is paused, the message waits;
 * - `no-answer` — the last turn ended without a reply, or the wake did not take: Retry wakes it again;
 * - `console-blocked` — the PM's calls got a sign-in page instead of the console (#1616): what to open, and Retry;
 * - `role-disabled` — the team configuration has the PM switched off;
 * - `wake-failed` — the wake itself was refused (a 429, no network), worded by its failure;
 * - `none` — nothing to say.
 */
export type ChatWakeView =
  | 'none'
  | 'typing'
  | 'queued'
  | 'account-stopped'
  | 'runner-offline'
  | 'runner-paused'
  | 'runner-none'
  | 'runner-limited'
  | 'team-paused'
  | 'budget'
  | 'failure-streak'
  | 'no-answer'
  | 'console-blocked'
  | 'role-disabled'
  | 'wake-failed';

/**
 * How a paused line tells the reader to resume (#1553 slice 3): `word` where the chat's «продолжай» runs (`tracker =
 * 'console'`, a reader who may write), `actions` where it would be refused (GitHub Issues, or a cut-over project: the
 * commands panel's Возобновить), `none` for a member and while the account is stopped, where lifting the project's
 * pause alone would not set the team working.
 */
export type ChatResumeHint = 'word' | 'actions' | 'none';

export function chatResumeHintOf(
  canWrite: boolean,
  takesCommandWords: boolean,
  status: ChatStatusDto | null,
): ChatResumeHint {
  if (!canWrite || status === null || status.accountStopped === true) {
    return 'none';
  }
  return takesCommandWords ? 'word' : 'actions';
}

/** The status to its line; a `stale` status being woken right now says nothing until the wake answered. */
export function chatWakeViewOf(
  status: ChatStatusDto | null,
  wakeFailure: ChatFailure | null,
  isWaking: boolean,
): ChatWakeView {
  if (status === null) {
    return 'none';
  }
  if (
    wakeFailure !== null &&
    wakeFailure.kind !== 'role-disabled' &&
    wakeFailure.kind !== 'nothing-pending'
  ) {
    return 'wake-failed';
  }
  switch (status.wake) {
    case 'idle':
      return 'none';
    case 'running':
      return 'typing';
    case 'role-disabled':
      return 'role-disabled';
    case 'failed':
      if (isWaking) {
        return 'none';
      }
      return isChatTurnFailure(status.failure) ? status.failure : 'no-answer';
    case 'stale':
    case 'stalled':
      return isWaking ? 'none' : 'no-answer';
    case 'queued':
      break;
  }
  if (wakeFailure?.kind === 'role-disabled') {
    return 'role-disabled';
  }
  if (status.accountStopped === true) {
    return 'account-stopped';
  }
  switch (status.pausedBy) {
    case 'owner':
    case 'other':
      return 'team-paused';
    case 'system:budget':
      return 'budget';
    case 'system:failure-streak':
      return 'failure-streak';
    case null:
      break;
  }
  switch (status.runnerAvailability) {
    case 'offline':
      return 'runner-offline';
    case 'paused':
      return 'runner-paused';
    case 'none':
      return 'runner-none';
    case 'limited':
      return 'runner-limited';
    case 'team-paused':
      return 'team-paused';
    case 'ready':
      return 'queued';
  }
}

/**
 * The quiet line under the last message (#17 §3): the PM's turn in words — typing, queued and why it may wait,
 * paused, not answered with Retry. Never a spinner forever: every state is a function of the status the Worker
 * derived from rows, and only `running` shows one.
 */
@Component({
  selector: 'tc-chat-wake',
  imports: [Button, RouterLink, Spinner, TranslocoPipe],
  templateUrl: './chat-wake-line.html',
  styleUrl: './chat-wake-line.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-chat-wake',
    '[attr.data-wake]': 'view()',
    '[class.tc-chat-wake--empty]': 'view() === "none"',
  },
})
export class ChatWakeLine {
  readonly status = input<ChatStatusDto | null>(null);
  readonly wakeFailure = input<ChatFailure | null>(null);
  readonly isWaking = input(false);
  /** The project's display name, for the paused and budget lines. */
  readonly name = input.required<string>();
  /** When the paused runners claim again; only the account's owner reads runners, so a member gets the plain line. */
  readonly pause = input<ChatPauseLine | null>(null);
  /** What the owner's and the team's own pause lines add about resuming; a budget pause has its own way. */
  readonly resumeHint = input<ChatResumeHint>('none');
  readonly retry = output<void>();

  protected readonly runnersUrl = CHAT_RUNNERS_URL;
  protected readonly failureStreak = TEAM_FAILURE_STREAK_PAUSE;
  protected readonly view = computed(() =>
    chatWakeViewOf(this.status(), this.wakeFailure(), this.isWaking()),
  );
  protected readonly wakeFailureKey = computed(() => {
    const failure = this.wakeFailure();
    return failure === null ? null : chatFailureKeyOf(failure);
  });
}
