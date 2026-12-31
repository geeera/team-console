import { LiveAnnouncer } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoPluralPipe, TranslocoService } from '@console/shared/i18n';
import { Button, Card, Icon, type IconName } from '@console/shared/ui';
import {
  isChatActionUnderstood,
  isChatDecisionKind,
  type ChatActionDto,
  type ChatActionViewState,
  type ChatTeamPauser,
} from '@shared/contracts';
import {
  chatActionCopyKindOf,
  chatActionFieldsOf,
  chatActionItemNumberOf,
  chatActionTitleOf,
  chatActionYesOf,
  chatDecisionEffectOf,
  chatDecisionWordCopyOf,
  chatResumeLinesOf,
  isChatRunCard,
  isLongChatActionText,
  type ChatActionField,
  type ChatCopy,
} from './chat-action.model';
import { chatFailureKeyOf, closesChatCard, type ChatFailure } from './chat-failure';
import type { ChatActionTap } from './chat.store';

let nextId = 0;

interface StateMark {
  readonly icon: IconName;
  readonly tone: 'positive' | 'negative' | 'neutral';
}

/**
 * A finished card's small mark beside its state word. The kit's side stamp would take a column of the card's width
 * on the phone, and a receipt under a chat reply stays compact.
 */
const MARK_OF_STATE: Readonly<Record<ChatActionViewState, StateMark | null>> = {
  proposed: null,
  confirmed: { icon: 'check', tone: 'positive' },
  executed: { icon: 'check', tone: 'positive' },
  stale: { icon: 'minus', tone: 'neutral' },
  dismissed: { icon: 'x', tone: 'negative' },
  expired: { icon: 'minus', tone: 'neutral' },
};

/** Refusals that say the console alone decides this card, whatever the card last read said. */
const CONSOLE_ONLY_FAILURES = new Set<ChatFailure['kind']>(['action-console-only', 'decision-console-only']);

/**
 * How long «Да» and «Нет» ignore a pointer tap after the card first appears or the thread scrolls by itself (PR #1590):
 * a card that slides under a finger already on its way down must not take that tap. Long enough for one reflex tap,
 * short enough that a deliberate one never meets it. The buttons stay focusable and look the same meanwhile, and
 * keyboard and assistive-technology activation is never held back (`isGuardedTap`).
 */
export const CHAT_CARD_TAP_GUARD_MS = 600;

/** A failure a second tap may get past: no answer, a raced write or a server error; a closed card never. */
const RETRYABLE = new Set<ChatFailure['kind']>(['offline', 'timeout', 'action-conflict', 'error']);

/** One field as the template draws it: the PM's text folded when long, or the console's own value. */
interface FieldView {
  readonly id: string;
  readonly field: ChatActionField;
  readonly isLong: boolean;
  readonly length: number;
}

/**
 * The card a PM reply carries (#1553, ADR 0011 d.8–11): what the action writes, field by field, in the console's own
 * words, the PM's title, body or note as plain text (`textContent`, `dir="auto"`, never markdown or HTML) folded with
 * its length when long, and the state. While it is an open proposal the owner answers with a button that names the
 * action, or «Нет»; a `console` card offers no yes here, and a member (`canAct` off) sees no buttons. After an
 * answer focus moves to the state line, and a state change is announced once, here (the thread's log is told off).
 * A decision card (#1553 slice 4) shows what the Worker read from the task and has words of its own for its states, so
 * declining the card never reads as rejecting the task; its word is the decision's own, never «да».
 * A card proposed with attached files in view (#1555) says so and shows the PM's whole text; only a tap confirms it.
 */
@Component({
  selector: 'tc-chat-action-card',
  imports: [Button, Card, Icon, RouterLink, TranslocoPipe, TranslocoPluralPipe],
  templateUrl: './chat-action-card.html',
  styleUrl: './chat-action-card.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'tc-chat-action-card',
    'aria-live': 'off',
    '[attr.data-state]': 'state()',
    '[attr.data-kind]': 'action().kind',
    '[attr.data-armed]': 'isArmed()',
  },
})
export class ChatActionCard {
  private readonly announcer = inject(LiveAnnouncer);
  private readonly transloco = inject(TranslocoService);
  private readonly statusLine = viewChild.required<ElementRef<HTMLElement>>('statusLine');
  private readonly group = viewChild.required<unknown, ElementRef<HTMLElement>>('group', {
    read: ElementRef,
  });
  private readonly errorLine = viewChild<ElementRef<HTMLElement>>('errorLine');
  private readonly yesButton = viewChild<string, ElementRef<HTMLElement>>('yesButton', { read: ElementRef });
  private readonly undoButton = viewChild<string, ElementRef<HTMLElement>>('undoButton', {
    read: ElementRef,
  });

  readonly action = input.required<ChatActionDto>();
  /** The state shown now: the store's, with a proposal past `expiresAt` already `expired`. */
  readonly state = input.required<ChatActionViewState>();
  readonly slug = input.required<string>();
  /** The owner of the project may answer; a member reads the card only. */
  readonly canAct = input(false);
  /** The tap on its way, if any: both buttons stay focusable and say they are busy. */
  readonly tap = input<ChatActionTap | null>(null);
  readonly failure = input<ChatFailure | null>(null);
  /** The composer's chip names this card: a «да» in the field confirms it, and the card says so. */
  readonly hasChip = input(false);
  /** The owner may put the chip on this card by hand (it is the newest open one a word confirms, and no chip is up). */
  readonly offersField = input(false);
  /** Moves each time the thread scrolls by itself, so the card ignores taps for the guard time again. */
  readonly rearm = input(0);
  /** Who paused the team now, from the chat status: an open resume card names the cause before the owner answers. */
  readonly livePause = input<ChatTeamPauser | null>(null);
  /** The owner's yes to a decision waits to be sent and can still be taken back. */
  readonly held = input(false);
  readonly answer = output<ChatActionTap>();
  readonly undo = output<void>();
  /** The owner asked to answer this card with a word in the message field. */
  readonly useField = output<void>();

  protected readonly id = `tc-chat-action-${String(nextId++)}`;
  protected readonly title = computed(() => chatActionTitleOf(this.action()));
  protected readonly yes = computed(() => chatActionYesOf(this.action()));
  protected readonly isDecision = computed(() => isChatDecisionKind(this.action().kind));
  protected readonly mark = computed<StateMark | null>(() => {
    const state = this.state();
    if (this.isDecision() && state === 'dismissed') {
      return { icon: 'minus', tone: 'neutral' };
    }
    return this.action().kind === 'decision.reject' && state === 'executed'
      ? { icon: 'x', tone: 'negative' }
      : MARK_OF_STATE[state];
  });
  protected readonly stateKey = computed(() => {
    const state = this.state();
    if (this.isDecision() && state === 'executed') {
      return `chat.action.decision.state.${chatActionCopyKindOf(this.action().kind)}`;
    }
    return this.isDecision() && state === 'dismissed'
      ? 'chat.action.decision.state.dismissed'
      : `chat.action.state.${state}`;
  });
  protected readonly isOpen = computed(() => this.state() === 'proposed');
  /** A card from a newer Worker says more than this console can show: it may be dismissed, never confirmed here. */
  protected readonly isUnderstood = computed(() => isChatActionUnderstood(this.action()));
  private readonly isConsoleOnly = computed(() => {
    const failure = this.failure();
    return (
      this.action().confirmWith === 'console' || (failure !== null && CONSOLE_ONLY_FAILURES.has(failure.kind))
    );
  });
  /** An open decision card whose task moved: the Worker can no longer say what it would decide. */
  private readonly hasTaskMoved = computed(() => this.isDecision() && this.action().decision === null);
  /** Only an open card waits: one that closed meanwhile says how it closed. */
  protected readonly isHeld = computed(() => this.held() && this.isOpen());
  protected readonly offersYes = computed(() => {
    const { confirmWith } = this.action();
    return (
      this.isOpen() &&
      !this.isHeld() &&
      this.canAct() &&
      (confirmWith === 'word' || confirmWith === 'tap') &&
      !this.isConsoleOnly() &&
      this.isUnderstood()
    );
  });
  protected readonly offersNo = computed(() => this.isOpen() && !this.isHeld() && this.canAct());
  protected readonly isBusy = computed(() => this.tap() !== null);
  /** The word that answers a decision card from the message field; `null` for a card «да» confirms. */
  protected readonly word = computed(() => chatDecisionWordCopyOf(this.action()));
  protected readonly effect = computed(() => (this.isOpen() ? chatDecisionEffectOf(this.action()) : null));
  protected readonly hasPmText = computed(() => this.action().text !== null);
  /** The PM had attached files before it (#1555): its words may be a file's, so the card says it and folds none. */
  protected readonly filesNoteKey = computed(() => {
    if (this.action().fromFiles !== true || !this.isOpen()) {
      return null;
    }
    return this.hasPmText() ? 'chat.action.files.text' : 'chat.action.files.plain';
  });
  protected readonly resumeLines = computed(() =>
    chatResumeLinesOf(this.action(), this.state(), this.livePause()),
  );
  protected readonly fields = computed<readonly FieldView[]>(() =>
    chatActionFieldsOf(this.action()).map((field, index) => {
      const text = 'text' in field ? field.text : '';
      return {
        id: `${this.id}-field-${String(index)}`,
        field,
        // A decision's long text is the task's own, never the PM's: it folds as before.
        isLong: isLongChatActionText(text) && (this.isDecision() || this.action().fromFiles !== true),
        length: [...text].length,
      };
    }),
  );
  /** A run or team card's link to the run page, built from the slug alone. */
  protected readonly runLink = computed(() =>
    isChatRunCard(this.action()) ? ['/p', this.slug(), 'run'] : null,
  );
  protected readonly link = computed(() => {
    const action = this.action();
    if (isChatRunCard(action)) {
      return null;
    }
    const number = chatActionItemNumberOf(action);
    return action.link === null || number === null
      ? null
      : { key: action.link.itemKey, route: ['/p', this.slug(), 't', String(number)] };
  });
  protected readonly statusKey = computed(() => {
    const state = this.state();
    if (state !== 'proposed') {
      return this.isDecision() && state !== 'confirmed' && state !== 'expired'
        ? `chat.action.decision.status.${state}`
        : `chat.action.status.${state}`;
    }
    if (this.isHeld()) {
      return 'chat.action.decision.status.held';
    }
    if (this.hasTaskMoved()) {
      return 'chat.action.decision.status.moved';
    }
    if (this.isConsoleOnly()) {
      return this.isDecision() ? 'chat.action.decision.status.consoleOnly' : 'chat.action.status.consoleOnly';
    }
    if (!this.isUnderstood()) {
      return 'chat.action.status.unknown';
    }
    if (!this.canAct()) {
      return 'chat.action.status.waiting';
    }
    // Only the card the chip names may promise that a «да» in the field confirms it.
    if (this.hasChip()) {
      return this.isDecision()
        ? 'chat.action.decision.status.proposedChip'
        : 'chat.action.status.proposedChip';
    }
    return 'chat.action.status.proposed';
  });
  protected readonly failureKey = computed(() => {
    const failure = this.failure();
    // Once a refusal has closed the card, its state line says the same thing; one sentence is enough.
    if (
      failure === null ||
      CONSOLE_ONLY_FAILURES.has(failure.kind) ||
      (closesChatCard(failure) && !this.isOpen())
    ) {
      return null;
    }
    return chatFailureKeyOf(failure);
  });
  protected readonly canRetry = computed(() => {
    const failure = this.failure();
    return failure !== null && !closesChatCard(failure) && RETRYABLE.has(failure.kind) && this.isOpen();
  });
  /** A finished card is a receipt: its fields wait behind one control, the title, state and link stay in view. */
  protected readonly showsFields = computed(() => this.isOpen() || this.isDetailsOpen());
  protected readonly isDetailsOpen = signal(false);
  /** Field ids the owner unfolded. */
  protected readonly unfolded = signal<ReadonlySet<string>>(new Set());
  /** The answer last given here, so a retry repeats it and focus lands on the state line once it is through. */
  private lastAnswer: ChatActionTap | null = null;
  /** The owner pressed «Отменить» on the decision held now. */
  private isTakenBack = false;
  /** «Да» and «Нет» take a pointer tap only once the card has held still for `CHAT_CARD_TAP_GUARD_MS`. */
  protected readonly isArmed = signal(false);
  /** The button a pointer last went down on while the card was unsettled; its click is held back. */
  private guardedTarget: EventTarget | null = null;
  /** What had focus when the card last appeared or moved: only that focus shows the owner aimed before it moved. */
  private focusedAtRearm: Element | null = null;

  constructor() {
    effect((onCleanup) => {
      this.rearm();
      // «Отменить» takes the place of «Да» and back: a double tap must not answer and undo at once.
      this.isHeld();
      // A failed answer scrolls its reason into view, so the card moves then too.
      this.errorLine();
      this.isArmed.set(false);
      this.focusedAtRearm = untracked(() => document.activeElement);
      const timer = setTimeout(() => this.isArmed.set(true), CHAT_CARD_TAP_GUARD_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      const line = this.errorLine()?.nativeElement;
      untracked(() => {
        if (line !== undefined && this.lastAnswer !== null) {
          // The chip comes back with the failure and makes the message field taller, over the end of this card.
          // jsdom has no scrollIntoView.
          line.scrollIntoView?.({ block: 'center' });
        }
      });
    });
    let wasHeld = false;
    effect(() => {
      const isHeld = this.isHeld();
      const button = isHeld ? this.undoButton() : this.yesButton();
      untracked(() => {
        if (!this.isOpen()) {
          wasHeld = false;
          return;
        }
        // The new button is drawn after this runs; its query brings the effect back.
        if (wasHeld === isHeld || button === undefined) {
          return;
        }
        wasHeld = isHeld;
        // A wait that ends by itself was sent: only the owner's «Отменить» may say that nothing was.
        const line = isHeld ? this.statusKey() : this.isTakenBack ? 'chat.action.decision.undone' : null;
        this.isTakenBack = false;
        if (line !== null) {
          void this.announcer.announce(this.transloco.translate(line), 'polite');
        }
        // The pressed button is gone: focus goes to the one in its place, unless the owner is elsewhere already.
        if (isHeld || this.hasFocusFallenOut()) {
          button.nativeElement.focus({ preventScroll: true });
        }
      });
    });
    let shown: ChatActionViewState | null = null;
    effect(() => {
      const state = this.state();
      untracked(() => {
        if (shown !== null && shown !== state) {
          const title = this.transloco.translate(this.title().key, this.title().params);
          const line = this.transloco.translate(this.statusKey());
          const lifted = this.resumeLines().map((copy) => this.transloco.translate(copy.key, copy.params));
          void this.announcer.announce([`${title}.`, line, ...lifted].join(' '), 'polite');
          if (this.lastAnswer !== null) {
            this.lastAnswer = null;
            // The buttons are gone: focus stays on this card instead of falling back to the page.
            queueMicrotask(() => this.statusLine().nativeElement.focus());
          }
        }
        shown = state;
      });
    });
  }

  /**
   * Focus on the card as a whole, named by its title, never on «Да» (#1618): a jump the thread made to it must not
   * leave the next key press on a button.
   */
  focus(): void {
    this.group().nativeElement.focus({ preventScroll: true });
  }

  /**
   * Notes a pointer landing on a button of a card that has not held still (SECURITY on PR #1600: every such tap, not
   * the first alone). A button that had focus already when the card last appeared or moved is exempt: a keyboard or
   * screen-reader user aimed at it before the card moved. Focus gained since proves nothing, a tap gives it too.
   */
  protected notePointer(event: PointerEvent): void {
    const isPointer =
      event.pointerType === 'mouse' || event.pointerType === 'touch' || event.pointerType === 'pen';
    const wasAimedAt =
      event.currentTarget === this.focusedAtRearm && document.activeElement === event.currentTarget;
    this.guardedTarget = !this.isArmed() && isPointer && !wasAimedAt ? event.currentTarget : null;
  }

  /**
   * Whether this click is a pointer tap `notePointer` held back, judged by where its pointer went down, so a press that
   * outlasts the guard is held back too. A click with `detail` 0 always passes: Enter, Space and the clicks screen
   * readers send without a pointer report no click count in Chrome, Firefox and Safari.
   */
  private isGuardedTap(event: MouseEvent): boolean {
    const isGuarded =
      event.detail !== 0 && this.guardedTarget !== null && this.guardedTarget === event.currentTarget;
    this.guardedTarget = null;
    return isGuarded;
  }

  protected give(answer: ChatActionTap, event?: MouseEvent): void {
    if (event !== undefined && this.isGuardedTap(event)) {
      return;
    }
    if (this.isBusy()) {
      return;
    }
    this.lastAnswer = answer;
    this.answer.emit(answer);
  }

  protected takeBack(event: MouseEvent): void {
    if (this.isGuardedTap(event)) {
      return;
    }
    this.lastAnswer = null;
    this.isTakenBack = true;
    this.undo.emit();
  }

  /** The focused button was removed, so the browser put focus back on the page. */
  private hasFocusFallenOut(): boolean {
    const active = document.activeElement;
    return active === null || active === document.body;
  }

  protected retry(): void {
    this.give(this.lastAnswer ?? 'confirm');
  }

  protected toggleDetails(): void {
    this.isDetailsOpen.update((open) => !open);
  }

  protected isUnfolded(id: string): boolean {
    return this.unfolded().has(id);
  }

  protected toggle(id: string): void {
    this.unfolded.update((held) => {
      const next = new Set(held);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  }

  protected textOf(field: ChatActionField): string | null {
    return 'text' in field ? field.text : null;
  }

  protected copyOf(field: ChatActionField): ChatCopy | null {
    return 'copy' in field ? field.copy : null;
  }
}
