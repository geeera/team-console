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
import { AttachButton, AttachField } from '@console/entities/attachment';
import {
  canRetypeChatConfirmation,
  chatActionChipOf,
  chatActionChipSubjectOf,
  chatDecisionWordCopyOf,
  ChatStore,
  chatFailureKeyOf,
  endsChatConfirmation,
  newChatClientKey,
  type ChatFailure,
} from '@console/entities/chat';
import { NetworkStatus } from '@console/shared/api';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { PersistedStateStore } from '@console/shared/persisted-state';
import { Button, Chip, Icon, IconButton, isPhoneSignal } from '@console/shared/ui';
import { isolatedText, truncateText } from '@console/shared/utils';
import {
  CHAT_BODY_MAX_CHARS,
  chatCommandOf,
  confirmsChatAction,
  isChatActionUnderstood,
  type AttachmentDto,
  type ChatActionDto,
} from '@shared/contracts';
import { looksBlank } from '@shared/plain-text';

let nextId = 0;

/** Enough of a refused message to know which one it was. */
const FAILED_WORDS_MAX = 80;

/** A send as it went out: a retry repeats exactly this text, card and files under the same key, so one row is stored. */
interface PendingMessage {
  readonly slug: string;
  readonly body: string;
  readonly key: string;
  readonly confirms: string | undefined;
  readonly files: readonly AttachmentDto[];
}

const idsOf = (files: readonly AttachmentDto[]): readonly string[] => files.map((file) => file.id);
const areSameFiles = (a: readonly AttachmentDto[], b: readonly AttachmentDto[]): boolean =>
  idsOf(a).join() === idsOf(b).join();

/**
 * The composer under the thread (#17, Paper Desk `.composer`): the textarea is the project's persisted `chatDraft`
 * (kept on this device across a project switch and an iOS eviction), cleared only once the Worker stored the
 * message. A send mints one client key and keeps it until a 2xx: a double tap, a retry after a drop or a changed
 * network posts once. A 429 shows the wait and is never retried by itself; a 422 marks the field; offline turns
 * Send off with the reason. Members never see this: the thread hides it by role or on the Worker's 403.
 *
 * The confirmation chip (#1553, ADR 0011 d.9): «Подтверждаю: … «title»» names the newest open proposal on screen
 * that a word may confirm, by its action and the PM's title. It attaches by itself only while the field is empty and
 * no chip has gone yet in this view. It keeps its card: once another card is newer, or this one closes, the chip goes
 * (never moved to the newer card), a line says so whatever the field holds, and from then on a chip comes only from
 * the owner's own «Ответить «да» в поле» on a card (`attachChip`), until a chip's confirmation lands (PR #1590). A send
 * carries `confirms` only when the chip is there, still names the newest open card at that moment, and the whole text
 * is that card's word («да», or a decision's own: «одобряю TC-12»); anything else is an ordinary message. A refused
 * confirmation keeps the text and says why. The owner removes the chip with its ×.
 *
 * With files on (#1555) files alone are enough to send. Send waits for uploads on their way and goes by itself after the
 * last; a failed one holds it. A message with files is never a confirmation or a command (ADR 0016), and a line says so
 * while the text would read as one.
 */
@Component({
  selector: 'tc-send-message',
  imports: [AttachButton, AttachField, Button, Chip, Icon, IconButton, TranslocoPipe],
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

  private readonly files = viewChild.required(AttachField);

  readonly slug = input.required<string>();
  /** The project's display name, for «Написать PM проекта {name}»; the phone's hint leaves it out (#1649). */
  readonly name = input.required<string>();
  /** A name may be any length, and the phone has one line for the hint. */
  protected readonly isPhone = isPhoneSignal();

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
  /** Send was pressed while files are on their way. */
  protected readonly isWaiting = signal(false);
  private readonly hasFiles = computed(() => this.files().count() > 0);
  /** The files make an ordinary message of what would otherwise confirm the chip's card or command the team. */
  protected readonly needsFilesNote = computed(
    () => this.hasFiles() && (this.shownChip() !== null || chatCommandOf(this.draft()) !== null),
  );
  /** The last failure of this composer's send, worded by its key; a 422 also marks the field. */
  protected readonly failure = signal<ChatFailure | null>(null);
  /** The first words of an earlier message the failure is about, when it is not the one in the field. */
  private readonly failedWords = signal<string | null>(null);
  protected readonly failureLine = computed(() => {
    const failure = this.failure();
    if (failure === null) {
      return null;
    }
    const text = this.failedWords();
    return failure.kind === 'files-refused' && text !== null
      ? { key: 'chat.filesRefusedNamed', params: { text } }
      : { key: chatFailureKeyOf(failure), params: {} };
  });
  protected readonly isInvalid = computed(
    () => this.failure()?.kind === 'invalid' || this.failure()?.kind === 'key-reused',
  );
  protected readonly describedBy = computed(
    () =>
      [
        this.needsFilesNote() ? `${this.id}-files` : this.shownChip() !== null ? `${this.id}-chip` : null,
        this.failure() !== null ? `${this.id}-error` : null,
        this.isOffline() ? `${this.id}-offline` : null,
      ]
        .filter((part) => part !== null)
        .join(' ') || null,
  );
  /** A refused confirmation stored nothing: the owner is told their text is still here. */
  protected readonly isTextKept = computed(() => {
    const failure = this.failure();
    return failure !== null && endsChatConfirmation(failure);
  });
  private pending: PendingMessage | null = null;
  /** Sends with files that got no clear answer, by client key: a Retry on their row in the thread may still land. */
  private readonly unanswered = new Map<string, PendingMessage>();
  /** This composer's own send is out: its answer, not the effects, decides the pending row and the chip. */
  private readonly isSendingOwn = signal(false);
  /** The card the chip names; it is never retargeted, only removed. */
  protected readonly chip = signal<ChatActionDto | null>(null);
  /** The chip on screen: away while the owner's button answer to its card is on its way, back if that fails. */
  private readonly shownChip = computed(() => {
    const chip = this.chip();
    return chip === null || this.store.isAnswering(chip.id) ? null : chip;
  });
  protected readonly chipCopy = computed(() => {
    const chip = this.shownChip();
    return chip === null ? null : { ...chatActionChipOf(chip), subject: chatActionChipSubjectOf(chip) };
  });
  /** The word a decision card takes, for the chip's hint; `null` where «да» confirms. */
  protected readonly chipWord = computed(() => {
    const chip = this.shownChip();
    return chip === null ? null : chatDecisionWordCopyOf(chip);
  });
  /** The card the chip names, for the thread to mark that card; `null` without a chip. */
  readonly chipActionId = computed(() => this.shownChip()?.id ?? null);
  /** The chip went without its confirmation landing: the owner is told, until the next send or chip. */
  protected readonly isChipGone = signal(false);
  /**
   * Once a chip has gone without its confirmation landing, none attaches by itself again: a newer card (even one that
   * reads the same) gets a chip only from the owner's own act on it, so a «да» meant for one card never meets another.
   */
  private readonly isAutoChipHeld = signal(false);
  /** Cards whose chip the owner removed or already used: never attached again by themselves. */
  private readonly spentChips = new Set<string>();

  constructor() {
    effect(() => {
      const newest = this.store.newestOpenProposal();
      const isEmpty = this.isEmpty() && !this.hasFiles();
      const isHeld = this.isAutoChipHeld();
      const isSendingOwn = this.isSendingOwn();
      untracked(() => {
        // While this composer's own confirmation is out, its answer decides what becomes of the chip.
        if (isSendingOwn) {
          return;
        }
        const chip = this.chip();
        if (chip !== null && newest?.id !== chip.id) {
          this.loseChip(chip.id);
          return;
        }
        if (
          chip === null &&
          !isHeld &&
          isEmpty &&
          newest !== null &&
          this.canChip(newest) &&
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
        if (mine !== null && mine.slug !== this.slug()) {
          // The switch took the row away, which says nothing about the message.
          this.pending = null;
        } else if (
          mine !== null &&
          !this.isSendingOwn() &&
          !pending.some((send) => send.clientKey === mine.key)
        ) {
          this.pending = null;
          this.unanswered.delete(mine.key);
          const refusal = this.store.takeRefusal(mine.key);
          if (refusal !== null) {
            // The Retry was refused, not stored: the text stays with the reason.
            this.showRefusal(refusal, mine.files);
            if (mine.confirms !== undefined) {
              this.dropRefusedChip(mine.confirms, refusal);
            }
            return;
          }
          this.failure.set(null);
          this.clearSent(mine);
        }
        this.settleUnanswered(new Set(pending.map((send) => send.clientKey)));
      });
    });
  }

  /** Whether the owner's own «Ответить «да» в поле» may put the chip on `action`: the newest open card a word confirms. */
  canAttachChipTo(action: ChatActionDto): boolean {
    return this.chip() === null && this.store.newestOpenProposal()?.id === action.id && this.canChip(action);
  }

  /** The owner's deliberate act on a card: the chip names that card, and the field takes the focus for the word. */
  attachChip(action: ChatActionDto): void {
    if (!this.canAttachChipTo(action)) {
      return;
    }
    this.spentChips.delete(action.id);
    this.chip.set(action);
    this.isChipGone.set(false);
    this.field().nativeElement.focus();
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
    const files = this.files();
    if (this.isEmpty() && !this.hasFiles()) {
      this.field().nativeElement.focus();
      return;
    }
    if (this.isOff() || this.isWaiting()) {
      return;
    }
    if (files.hasFailed()) {
      files.showProblem();
      return;
    }
    if (files.isBusy() && !(await this.areFilesReady())) {
      return;
    }
    const attached = files.ready();
    if (this.isEmpty() && attached.length === 0) {
      // The last file was removed while Send waited for it.
      this.field().nativeElement.focus();
      return;
    }
    const slug = this.slug();
    const body = this.draft();
    const chip = this.shownChip();
    // The chip as rendered must still name the newest open card now; if that moved since, nothing is sent.
    if (chip !== null && this.store.newestOpenProposal()?.id !== chip.id) {
      this.loseChip(chip.id);
      return;
    }
    const confirms =
      chip !== null && attached.length === 0 && confirmsChatAction(chip, body) ? chip.id : undefined;
    const pending =
      this.pending !== null &&
      this.pending.slug === slug &&
      this.pending.body === body &&
      this.pending.confirms === confirms &&
      areSameFiles(this.pending.files, attached)
        ? this.pending
        : { slug, body, key: newChatClientKey(), confirms, files: attached };
    this.pending = pending;
    this.failure.set(null);
    this.isSendingOwn.set(true);
    this.unanswered.delete(pending.key);
    if (attached.length > 0) {
      files.markSending();
    }
    let result: Awaited<ReturnType<ChatStore['send']>>;
    try {
      result = await this.store.send(pending.body, pending.key, pending.confirms, pending.files);
    } finally {
      this.isSendingOwn.set(false);
    }
    if (!result.ok) {
      if (result.failure.kind === 'files-refused') {
        // Nothing was stored: the text stays, and each file still here asks to be uploaded again.
        this.showRefusal(result.failure);
        this.pending = null;
        this.store.takeRefusal(pending.key);
        return;
      }
      this.failedWords.set(null);
      this.failure.set(result.failure);
      if (attached.length > 0) {
        this.unanswered.set(pending.key, pending);
      }
      if (pending.confirms !== undefined && endsChatConfirmation(result.failure)) {
        // Nothing was stored and the same send would be refused again: the text stays.
        this.pending = null;
        this.store.takeRefusal(pending.key);
        this.dropRefusedChip(pending.confirms, result.failure);
      }
      return;
    }
    if (pending.confirms !== undefined) {
      // The chip's confirmation landed: the next card may get a chip by itself again.
      this.spendChip(pending.confirms);
      this.isAutoChipHeld.set(false);
    }
    this.isChipGone.set(false);
    this.pending = null;
    // Cleared only now: a refused or dropped send keeps the text for Retry.
    this.clearSent(pending);
    this.field().nativeElement.focus();
    void this.announcer.announce(this.transloco.translate('chat.sent'), 'polite');
  }

  /** «Отправим после загрузки»: resolves with whether the message can go now. */
  private async areFilesReady(): Promise<boolean> {
    const files = this.files();
    this.isWaiting.set(true);
    void this.announcer.announce(this.transloco.translate('attachments.sendWaiting'), 'polite');
    const outcome = await files.settled();
    this.isWaiting.set(false);
    if (outcome === 'failed') {
      files.showProblem();
    }
    return outcome === 'ready' && !this.isOff();
  }

  /**
   * Sends the owner has moved on from (another text or other files) that left the thread's unsent rows: a stored one
   * takes its files out of the field, a refused one says so. Another project's rows left with the switch, unanswered.
   */
  private settleUnanswered(pendingKeys: ReadonlySet<string>): void {
    for (const [key, { slug, body, files }] of this.unanswered) {
      if (pendingKeys.has(key)) {
        continue;
      }
      this.unanswered.delete(key);
      if (slug !== this.slug()) {
        continue;
      }
      const refusal = this.store.takeRefusal(key);
      if (refusal === null) {
        this.files().releaseSent(idsOf(files));
      } else {
        this.showRefusal(refusal, files, body);
      }
    }
  }

  /**
   * A refused send: the files still here say so themselves, else the line under the field does. `carried` are the files
   * of a send the thread repeated; `body` is its text when the field no longer holds it, since its row is gone too.
   */
  private showRefusal(refusal: ChatFailure, carried?: readonly AttachmentDto[], body = ''): void {
    const isOnFiles = this.files().tookRefusal(refusal.slug, carried && idsOf(carried));
    const words = body.trim().replace(/\s+/g, ' ');
    this.failedWords.set(looksBlank(words) ? null : isolatedText(truncateText(words, FAILED_WORDS_MAX)));
    this.failure.set(isOnFiles ? null : refusal);
  }

  /** Empties the field of a stored message. Changed since, it keeps the owner's text and the files not sent yet. */
  private clearSent(sent: PendingMessage): void {
    const files = this.files();
    if (sent.slug !== this.slug() || this.draft() !== sent.body || !areSameFiles(files.ready(), sent.files)) {
      files.releaseSent(idsOf(sent.files));
      return;
    }
    files.clear();
    this.drafts.setChatDraft(this.slug(), '');
  }

  /** The owner's × on the chip: the next send is an ordinary message, and focus stays in the field. */
  protected removeChip(): void {
    const chip = this.chip();
    if (chip !== null) {
      this.spendChip(chip.id);
      this.isAutoChipHeld.set(true);
    }
    this.field().nativeElement.focus();
  }

  private canChip(action: ChatActionDto): boolean {
    return action.confirmWith === 'word' && isChatActionUnderstood(action);
  }

  /**
   * The chip's card was replaced or closed: the chip goes and none comes back by itself. The owner is told, unless their
   * own button on the card closed it.
   */
  private loseChip(id: string): void {
    this.spendChip(id);
    this.isChipGone.set(!this.store.wasAnsweredHere(id));
    this.isAutoChipHeld.set(true);
  }

  /** The chip of a refused confirmation goes, unless the owner only has to type the word the refusal asks for. */
  private dropRefusedChip(id: string, refusal: ChatFailure): void {
    if (canRetypeChatConfirmation(refusal)) {
      return;
    }
    this.spendChip(id);
    this.isAutoChipHeld.set(true);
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
