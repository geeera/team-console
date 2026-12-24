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
import { ChatStore, chatFailureKeyOf, newChatClientKey, type ChatFailure } from '@console/entities/chat';
import { NetworkStatus } from '@console/shared/api';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { PersistedStateStore } from '@console/shared/persisted-state';
import { Button } from '@console/shared/ui';
import { CHAT_BODY_MAX_CHARS } from '@shared/contracts';

let nextId = 0;

/** A send as it went out: a retry repeats exactly this text under the same key, so the Worker stores one row. */
interface PendingMessage {
  readonly body: string;
  readonly key: string;
}

/**
 * The composer under the thread (#17, Paper Desk `.composer`): the textarea is the project's persisted `chatDraft`
 * (kept on this device across a project switch and an iOS eviction), cleared only once the Worker stored the
 * message. A send mints one client key and keeps it until a 2xx: a double tap, a retry after a drop or a changed
 * network posts once. A 429 shows the wait and is never retried by itself; a 422 marks the field; offline turns
 * Send off with the reason. Members never see this: the thread hides it by role or on the Worker's 403.
 */
@Component({
  selector: 'tc-send-message',
  imports: [Button, TranslocoPipe],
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
      [this.failure() !== null ? `${this.id}-error` : null, this.isOffline() ? `${this.id}-offline` : null]
        .filter((part) => part !== null)
        .join(' ') || null,
  );
  private pending: PendingMessage | null = null;

  constructor() {
    // The thread's own Retry on the not-sent row resends under the same key; once that lands, this text is sent too.
    effect(() => {
      const pending = this.store.pending();
      untracked(() => {
        const mine = this.pending;
        if (mine !== null && !pending.some((send) => send.clientKey === mine.key)) {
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
    const pending =
      this.pending !== null && this.pending.body === body ? this.pending : { body, key: newChatClientKey() };
    this.pending = pending;
    this.failure.set(null);
    const result = await this.store.send(pending.body, pending.key);
    if (!result.ok) {
      this.failure.set(result.failure);
      return;
    }
    this.pending = null;
    // Cleared only now: a refused or dropped send keeps the text for Retry.
    if (this.draft() === body) {
      this.drafts.setChatDraft(this.slug(), '');
    }
    this.field().nativeElement.focus();
    void this.announcer.announce(this.transloco.translate('chat.sent'), 'polite');
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void this.send();
    }
  }
}
