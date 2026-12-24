import { LiveAnnouncer } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  chatActionChipOf,
  ChatStore,
  chatFailureKeyOf,
  closesChatCard,
  newChatClientKey,
  type ChatFailure,
} from '@console/entities/chat';
import { NetworkStatus } from '@console/shared/api';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { PersistedStateStore } from '@console/shared/persisted-state';
import { Button, Chip, Icon, IconButton } from '@console/shared/ui';
import { CHAT_BODY_MAX_CHARS, isChatConfirmBody, type ChatActionDto } from '@shared/contracts';

let nextId = 0;

/** A send as it went out: a retry repeats exactly this text and card under the same key, so one row is stored. */
interface PendingMessage {
  readonly body: string;
  readonly key: string;
  readonly confirms: string | undefined;
}

/**
 * The composer under the thread (#17, Paper Desk `.composer`): the textarea is the project's persisted `chatDraft`
 * (kept on this device across a project switch and an iOS eviction), cleared only once the Worker stored the
 * message. A send mints one client key and keeps it until a 2xx: a double tap, a retry after a drop or a changed
 * network posts once. A 429 shows the wait and is never retried by itself; a 422 marks the field; offline turns
 * Send off with the reason. Members never see this: the thread hides it by role or on the Worker's 403.
 *
 * The confirmation chip (#1553, ADR 0011 d.9): «Подтверждаю: …» is attached while the field is empty and a card is
 * the newest open proposal on screen that a word may confirm. It keeps the card it was attached with: once another
 * card is newer, or this one closes, the chip goes (never moved to the newer card) and a line says so. A send carries
 * `confirms` only when the chip is there and the whole text is a confirmation word; anything else is an ordinary
 * message. A refused confirmation keeps the text and says why. The owner removes the chip with its ×.
 */
@Component({
  selector: 'tc-send-message',
  imports: [Button, Chip, Icon, IconButton, TranslocoPipe],
  templateUrl: './send-message.html',
  styleUrl: './send-message.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-send-message' },
})
export class SendMessage {
  private readonly store = inject(ChatStore);
  private readonly drafts = inject(PersistedStateStore);
  private readonly network = inject(NetworkStatus);
  private readonly transloco = inject(TranslocoService);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly field = viewChild.required<ElementRef<HTMLTextAreaElement>>('field');

  readonly slug = input.required<string>();
  /** The project's display name, for «Написать PM проекта {name}». */
  readonly name = input.required<string>();

  protected readonly id = `tc-send-message-${nextId++}`;
  protected readonly maxLength = CHAT_BODY_MAX_CHARS;
  protected readonly draft = computed(() => this.drafts.projects()[this.slug()]?.chatDraft ?? '');
  protected readonly isEmpty = computed(() => this.draft().trim() === '');
  /**
   * The exact text the last `fill()` (a chip tap) put in the field, or `null` once nothing has (#1544). The model is
   * deliberately simple: the draft *is* that text, so it is not a draft — a second chip tap replaces both at once,
   * and typing anything else leaves the draft and this value apart, which is what `hasDraft` below reads as
   * "edited". This signal also starts over at `null` whenever this component instance does — a reload (the
   * persisted draft cannot say it came from a chip), or simply leaving the chat and coming back (a fresh
   * `SendMessage`, e.g. a project switch): either way a draft already in the field reads as edited, never as an
   * untouched chip.
   */
  private readonly filledText = signal<string | null>(null);
  /** The field holds the owner's own words: a suggested message must not replace them (#1532, #1544). */
  readonly hasDraft = computed(() => !this.isEmpty() && this.draft() !== this.filledText());
  protected readonly isOffline = computed(() => !this.network.online());
  protected readonly isSending = computed(() => this.store.isSending());
  protected readonly isOff = computed(() => this.isOffline() || this.isSending());
  /** The last failure of this composer's send, worded by its key; a 422 also marks the field. */
  protected readonly failure = signal<ChatFailure | null>(null);
  protected readonly failureKey = computed(() => {
    const failure = this.failure();
    return failure === null ? null : chatFailureKeyOf(failure);
  });
  protected readonly isInvalid = computed(
    () => this.failure()?.kind === 'invalid' || this.failure()?.kind === 'key-reused',
  );
  protected readonly describedBy = computed(
    () =>
      [
        this.chip() !== null ? `${this.id}-chip` : null,
        this.failure() !== null ? `${this.id}-error` : null,
        this.isOffline() ? `${this.id}-offline` : null,
      ]
        .filter((part) => part !== null)
        .join(' ') || null,
  );
  /** A refused confirmation stored nothing: the owner is told their text is still here. */
  protected readonly isTextKept = computed(() => {
    const failure = this.failure();
    return failure !== null && (closesChatCard(failure) || failure.kind === 'confirm-word');
  });
  private pending: PendingMessage | null = null;
  private isSendingOwn = false;
  /** The card the chip names; it is never retargeted, only removed. */
  protected readonly chip = signal<ChatActionDto | null>(null);
  protected readonly chipCopy = computed(() => {
    const chip = this.chip();
    return chip === null ? null : chatActionChipOf(chip);
  });
  /** The chip went because its card stopped being the newest open one: the owner is told, until they type. */
  protected readonly isChipGone = signal(false);
  /** Cards whose chip the owner removed or already used: never attached again. */
  private readonly spentChips = new Set<string>();

  constructor() {
    effect(() => {
      const newest = this.store.newestOpenProposal();
      const isEmpty = this.isEmpty();
      untracked(() => {
        const chip = this.chip();
        if (chip !== null && newest?.id !== chip.id) {
          this.spentChips.add(chip.id);
          this.chip.set(null);
          // Only worth a line while the owner has words in the field that may have been meant for that card.
          this.isChipGone.set(!isEmpty);
        }
        if (
          this.chip() === null &&
          isEmpty &&
          newest !== null &&
          newest.confirmWith === 'word' &&
          !this.spentChips.has(newest.id)
        ) {
          this.chip.set(newest);
          this.isChipGone.set(false);
        }
      });
    });

    // The thread's own Retry on the not-sent row resends under the same key; once that lands, this text is sent too.
    effect(() => {
      const pending = this.store.pending();
      untracked(() => {
        const mine = this.pending;
        // While this composer's own send is out, its answer decides (a refused confirmation also leaves the list).
        if (mine !== null && !this.isSendingOwn && !pending.some((send) => send.clientKey === mine.key)) {
          this.pending = null;
          this.failure.set(null);
          if (this.draft() === mine.body) {
            this.drafts.setChatDraft(this.slug(), '');
          }
        }
      });
    });
  }

  protected setText(value: string): void {
    this.drafts.setChatDraft(this.slug(), value);
    this.failure.set(null);
    this.isChipGone.set(false);
    // A changed text is a new message: never send it under the key of the one that failed.
    if (this.pending !== null && this.pending.body !== value) {
      this.pending = null;
    }
  }

  /**
   * Puts `text` in the draft (the persisted `chatDraft`, as typing would) and focuses the field with the caret at the
   * end; nothing is sent. A suggested first message (#1532) arrives this way.
   */
  fill(text: string): void {
    if (this.isSending()) {
      return;
    }
    this.setText(text);
    this.filledText.set(text);
    const field = this.field().nativeElement;
    // The `[value]` binding catches up on the next render; the caret needs the text now.
    field.value = text;
    field.focus();
    field.setSelectionRange(text.length, text.length);
  }

  async send(): Promise<void> {
    if (this.isOff() || this.isEmpty()) {
      if (this.isEmpty()) {
        this.field().nativeElement.focus();
      }
      return;
    }
    const body = this.draft();
    const chip = this.chip();
    const confirms = chip !== null && isChatConfirmBody(body) ? chip.id : undefined;
    const pending =
      this.pending !== null && this.pending.body === body && this.pending.confirms === confirms
        ? this.pending
        : { body, key: newChatClientKey(), confirms };
    this.pending = pending;
    this.failure.set(null);
    this.isSendingOwn = true;
    let result: Awaited<ReturnType<ChatStore['send']>>;
    try {
      result = await this.store.send(pending.body, pending.key, pending.confirms);
    } finally {
      this.isSendingOwn = false;
    }
    if (!result.ok) {
      this.failure.set(result.failure);
      if (
        pending.confirms !== undefined &&
        (closesChatCard(result.failure) || result.failure.kind === 'confirm-word')
      ) {
        // Nothing was stored and the same send would be refused again: the text stays, the chip goes.
        this.pending = null;
        this.spendChip(pending.confirms);
      }
      return;
    }
    if (pending.confirms !== undefined) {
      this.spendChip(pending.confirms);
    }
    this.pending = null;
    // Cleared only now: a refused or dropped send keeps the text for Retry.
    if (this.draft() === body) {
      this.drafts.setChatDraft(this.slug(), '');
    }
    this.field().nativeElement.focus();
    void this.announcer.announce(this.transloco.translate('chat.sent'), 'polite');
  }

  /** The owner's × on the chip: the next send is an ordinary message, and focus stays in the field. */
  protected removeChip(): void {
    const chip = this.chip();
    if (chip !== null) {
      this.spendChip(chip.id);
    }
    this.field().nativeElement.focus();
  }

  private spendChip(id: string): void {
    this.spentChips.add(id);
    if (this.chip()?.id === id) {
      this.chip.set(null);
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void this.send();
    }
  }
}
