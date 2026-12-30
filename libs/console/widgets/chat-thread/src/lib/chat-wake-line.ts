import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { chatFailureKeyOf, type ChatFailure } from '@console/entities/chat';
import { projectSetupRouteOf } from '@console/entities/project';
import { AcceptRepository } from '@console/entities/runner';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, CopyCode, Icon, LiveDot } from '@console/shared/ui';
import {
  isChatTurnFailure,
  isRunnerLaunchRefusal,
  TEAM_FAILURE_STREAK_PAUSE,
  type ChatStatusDto,
} from '@shared/contracts';
import { chatRefusalCopyOf, PLUGIN_UPDATE_COMMAND } from './chat-refusal';
import { chatElapsedOf, type ChatTurnClock } from './chat-turn';

/** The runners' pause as the owner's line words it (#571): the reason and a local time; `null` when not known. */
export interface ChatPauseLine {
  readonly reason: string;
  readonly time: string;
}

/** Where the owner connects a runner when none serves the project (`jobs.none.open`). */
export const CHAT_RUNNERS_URL = '/settings/runners';

/**
 * What the one line under the last message says (the #17 copy check, S1–S9):
 * - `typing` — the PM is answering (the only state whose dot breathes, with the seconds counting, #1644);
 * - `queued` — a runner is ready, the job waits its turn;
 * - `account-stopped` — all work of the account is stopped (#1559): the message is kept until the resume;
 * - `runner-offline` | `runner-paused` | `runner-none` — why the queued job may wait long;
 * - `runner-limited` — every eligible runner waits for a Claude limit to reset (#1326 §4.4);
 * - `team-paused` | `budget` | `failure-streak` — the team is paused, the message waits;
 * - `no-answer` — the last turn ended without a reply, or the wake did not take: Retry wakes it again;
 * - `console-blocked` — the PM's calls got a sign-in page instead of the console (#1616): what to open, and Retry;
 * - `launch-refused` — the runner would not start the job (#1612): what is wrong, what to do, and then the owner starts
 *   the same message again;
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
  | 'launch-refused'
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
      // Another try would only wait: the team stopped itself, and the line says after what (#1612).
      if (status.pausedBy === 'system:failure-streak') {
        return 'failure-streak';
      }
      if (isRunnerLaunchRefusal(status.failure)) {
        return 'launch-refused';
      }
      return isChatTurnFailure(status.failure) ? 'console-blocked' : 'no-answer';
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

/** Queued and typing are one line that changes its words (#1644), so the line itself stays while they do. */
export type ChatTurnLine = 'queued' | 'typing';

/** How often the seconds of a running turn move on. */
export const CHAT_TURN_TICK_MS = 1_000;

/**
 * The quiet line under the last message (#17 §3): the PM's turn in words — queued, working with the seconds, why it may
 * wait, paused, not answered with Retry. Every state is a function of the status the Worker derived from rows; only
 * `running` has a breathing dot. The line is not a live region: the thread says each change once (#1644), and the
 * seconds are never read out by themselves.
 */
@Component({
  selector: 'tc-chat-wake',
  imports: [AcceptRepository, Button, CopyCode, NgTemplateOutlet, Icon, LiveDot, RouterLink, TranslocoPipe],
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
  /** Since when the running turn counts (`nextChatTurnClock`); `null` shows no seconds. */
  readonly clock = input<ChatTurnClock | null>(null);
  /** `owner/name` the project is linked to, for the command that accepts it; `null` while not known. */
  readonly repo = input<string | null>(null);
  readonly slug = input('');
  /** The reader is an owner, who is shown the command, the runners and Resume. */
  readonly canManage = input(false);
  readonly retry = output<void>();
  readonly resumeRequest = output<void>();

  private readonly now = signal(Date.now());

  protected readonly runnersUrl = CHAT_RUNNERS_URL;
  protected readonly setupRoute = computed(() => projectSetupRouteOf(this.slug()));
  protected readonly pluginUpdateCommand = PLUGIN_UPDATE_COMMAND;
  protected readonly failureStreak = TEAM_FAILURE_STREAK_PAUSE;
  protected readonly view = computed(() =>
    chatWakeViewOf(this.status(), this.wakeFailure(), this.isWaking()),
  );
  /** What the runner refused, for the failed turn or for the failure that paused the team. */
  protected readonly refusal = computed(() => {
    const status = this.status();
    const from = this.view() === 'launch-refused' ? status : status?.pauseCause;
    const reason = from?.failure;
    return isRunnerLaunchRefusal(reason)
      ? { code: reason, copy: chatRefusalCopyOf(reason), platform: from?.refusedOn ?? null }
      : null;
  });
  /** Nothing starts while all of the account's work is stopped, so no button promises it. */
  protected readonly canStartWork = computed(
    () => this.canManage() && this.status()?.accountStopped !== true,
  );
  protected readonly turn = computed<ChatTurnLine | null>(() => {
    const view = this.view();
    return view === 'queued' || view === 'typing' ? view : null;
  });
  protected readonly elapsed = computed(() =>
    this.view() === 'typing' ? chatElapsedOf(this.clock(), this.now()) : null,
  );
  protected readonly wakeFailureKey = computed(() => {
    const failure = this.wakeFailure();
    return failure === null ? null : chatFailureKeyOf(failure);
  });

  constructor() {
    // The seconds keep counting under reduced motion too: they are words, not motion.
    effect((onCleanup) => {
      if (this.view() !== 'typing' || (this.clock()?.runningSince ?? null) === null) {
        return;
      }
      this.now.set(Date.now());
      const timer = setInterval(() => this.now.set(Date.now()), CHAT_TURN_TICK_MS);
      onCleanup(() => clearInterval(timer));
    });
  }
}
