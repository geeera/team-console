import { DOCUMENT } from '@angular/common';
import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import { deletedByOwner } from '@console/entities/attachment';
import {
  ChatActionCard,
  ChatMessageRow,
  ChatStore,
  chatFailureKeyOf,
  type ChatMessageView,
  type PendingSend,
} from '@console/entities/chat';
import { SendMessage } from '@console/features/send-message';
import { TeamCommands } from '@console/features/team-commands';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import {
  ActionChip,
  Button,
  Icon,
  PinnedColumn,
  Spinner,
  StateBlock,
  ToggleChipGroup,
} from '@console/shared/ui';
import { chatCommandOf, type ChatMessageDto, type ChatRunKind, type ChatStatusDto } from '@shared/contracts';
import {
  applySuggestion,
  canApplySuggestion,
  CHAT_SUGGESTION_ACTION,
  CHAT_SUGGESTION_KEYS,
  type ChatSuggestionAction,
} from './chat-suggestions';
import {
  CARD_WATCH_REACH_PX,
  cardJumpOf,
  firstCardBelowOf,
  isBelowFreeArea,
  waitsForAnswer,
} from './answer-cue';
import { ChatFiles } from './chat-files';
import {
  CHAT_ANNOUNCEMENT_KEYS,
  CHAT_TURN_UNTOLD,
  chatTurnPhaseOf,
  closeChatTurn,
  narrateChatTurn,
  nextChatTurnClock,
  type ChatAnnouncement,
  type ChatTurnClock,
  type ChatTurnNarration,
  type ChatTurnPhase,
} from './chat-turn';
import { ChatWakeLine, chatResumeHintOf, chatWakeViewOf, type ChatPauseLine } from './chat-wake-line';
import {
  firstLineScrollTopOf,
  openingScrollTopOf,
  opensAtFirstLine,
  type ThreadOpening,
} from './thread-opening';

/** Sub-pixel rounding a reader at the end may be off by and still count as at the end. */
const AT_END_TOLERANCE_PX = 2;

/** How long after the open a newest reply's render still counts as part of it (a lazy chunk on a slow line). */
const OPENING_SETTLE_MS = 5_000;

/** The element whose `scrollTop` moves `element`: the nearest scrolling ancestor, else the document's. */
function scrollParentOf(element: Element): Element {
  let node = element.parentElement;
  while (node !== null) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
    node = node.parentElement;
  }
  return element.ownerDocument.scrollingElement ?? element.ownerDocument.documentElement;
}

/** Where an older page is kept in place: the first row and where its top edge was before the page arrived. */
interface ScrollAnchor {
  readonly element: HTMLElement;
  readonly top: number;
}

/** A row measured against the element that really scrolls it (#1643): the window or a pinned column. */
interface MeasuredRow {
  readonly scroller: Element;
  readonly opening: ThreadOpening;
}

/** What the button above the composer leads to: a reply that came while the owner read above, or a waiting card. */
type FreshCue = { readonly kind: 'reply' | 'answer'; readonly id: string };

const NOTHING_BELOW: ReadonlySet<string> = new Set();

/** The text of the thread's polite region; `n` makes a repeated message a new node, so it is read again. */
interface Announcement {
  readonly key: string;
  readonly n: number;
}

/**
 * The project's PM chat (#17): the thread oldest to newest with the newest at the bottom on open (a long newest reply
 * opens at its first line, #1643), older pages when the top comes into view (the scroll position kept), the one wake
 * line under the last message, and the composer.
 * Composes `ChatStore`, `ChatMessageRow`, `ChatWakeLine` and `SendMessage`; the store is provided here, so the
 * composer and the rows share one thread. A member reads and never writes: the composer is hidden by `canWrite` or
 * after the Worker's 403. An empty thread offers suggested first messages over the composer (#1532). A PM reply's
 * action card (#1553) sits under it; its buttons are the owner's alone, by the same rule as the composer.
 *
 * Motion and states (#1644, design 1618 §Motion): a sent message and a reply arriving under a reader at the end rise
 * into place; a reply arriving while the reader is scrolled up moves nothing and offers «Новый ответ» above the composer
 * instead, until they reach it. One polite region says each change of the turn once; the log itself stays quiet, so
 * nothing is read twice and the seconds are never read. The same button says «Нужен ваш ответ» (#1618) while a card
 * waiting for the owner's answer has its buttons below the view or under the composer, «Новый ответ» first.
 */
@Component({
  selector: 'tc-chat-thread',
  imports: [
    ActionChip,
    Button,
    ChatActionCard,
    ChatFiles,
    ChatMessageRow,
    ChatWakeLine,
    Icon,
    PinnedColumn,
    SendMessage,
    Spinner,
    StateBlock,
    ToggleChipGroup,
    TranslocoPipe,
  ],
  providers: [ChatStore],
  templateUrl: './chat-thread.html',
  styleUrl: './chat-thread.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-chat-thread' },
})
export class ChatThread {
  protected readonly store = inject(ChatStore);
  private readonly top = viewChild<ElementRef<HTMLElement>>('top');
  private readonly end = viewChild<ElementRef<HTMLElement>>('end');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  protected readonly composer = viewChild(SendMessage);
  private readonly cards = viewChildren(ChatActionCard);
  /** Counts the thread's own scrolls; the cards re-arm their tap guard on each. */
  protected readonly scrollEpoch = signal(0);
  private readonly composerBox = viewChild<ElementRef<HTMLElement>>('composerBox');
  private readonly cueBox = viewChild<ElementRef<HTMLElement>>('cueBox');
  /** What stands between the rows and the end: the turn's line and a notice. */
  private readonly tail = viewChild<ElementRef<HTMLElement>>('tail');
  /** The last known height of the composer and the tail, for `followGrowth`. */
  private readonly heights = new WeakMap<Element, number>();
  private readonly transloco = inject(TranslocoService);
  private readonly commands = inject(TeamCommands);
  private readonly injector = inject(Injector);
  private readonly page = inject(DOCUMENT);

  readonly slug = input.required<string>();
  /** The project's display name, for the composer's placeholder and the paused lines. */
  readonly name = input.required<string>();
  /** `false` for a member of the project's account: the thread is read-only for them. */
  readonly canWrite = input(true);
  /** `owner/name` of the project's repository, for the command that accepts it on a runner's computer (#1612). */
  readonly repo = input<string | null>(null);
  /** The runners' pause line for the owner (the board's #571 copy); `null` for a member or while unknown. */
  readonly pause = input<ChatPauseLine | null>(null);
  /** The project is on the console's tracker (`tracker = 'console'`), the only place the chat's command words run. */
  readonly takesCommandWords = input(false);
  /** A start, stop, pause or resume ran, or a refusal showed the team state on screen is old: refresh it once. */
  readonly teamChanged = output<void>();
  /** What a suggested first message does when tapped; the default is the one switch in `chat-suggestions.ts`. */
  readonly suggestionAction = input<ChatSuggestionAction>(CHAT_SUGGESTION_ACTION);

  protected readonly suggestionKeys = CHAT_SUGGESTION_KEYS;
  /** Off (still named and in place) while the owner's own draft is in the field, so nothing shifts as they type. */
  protected readonly suggestionsOff = computed(() => {
    const composer = this.composer();
    return composer !== undefined && !canApplySuggestion(composer);
  });

  protected readonly isEmpty = computed(
    () => this.store.messages().length === 0 && this.store.pending().length === 0,
  );
  protected readonly showsComposer = computed(() => this.canWrite() && !this.store.writeRefused());
  /** How the paused line tells the owner to resume: never a word the Worker would refuse, never on a stopped account. */
  protected readonly resumeHint = computed(() =>
    chatResumeHintOf(this.showsComposer(), this.takesCommandWords(), this.store.wake()),
  );
  /**
   * The command word a stored message carried beside a file (#1555), told only to who could send the word alone and
   * have it run. Its `run.start` copy points at the Board while the Worker's `CHAT_RUN_START_ENABLED` is off: change
   * the text together with that switch.
   */
  protected commandWithFilesOf(message: ChatMessageDto): ChatRunKind | null {
    const carriesFiles = (message.attachments?.length ?? 0) > 0;
    return carriesFiles && message.authorKind === 'owner' && this.takesCommandWords() && this.showsComposer()
      ? (chatCommandOf(message.body)?.kind ?? null)
      : null;
  }

  protected readonly pendingViews = computed(() =>
    this.store.pending().map((send) => ({ send, view: viewOf(send) })),
  );
  protected readonly failureKey = computed(() => {
    const failure = this.store.failure();
    return failure === null ? 'jobs.err.error' : chatFailureKeyOf(failure);
  });

  /**
   * The status the wake line shows. A turn that ended with a reply the tail has not brought yet keeps its line until
   * the reply is in: the line gives way to the answer in one change. Removed a read earlier, it would shorten the
   * thread under a reader near its end, and the browser would move what they read.
   */
  protected readonly shownWake = linkedSignal<
    { readonly status: ChatStatusDto | null; readonly newest: string | null },
    ChatStatusDto | null
  >({
    source: () => ({ status: this.store.wake(), newest: this.store.messages().at(-1)?.id ?? null }),
    computation: ({ status, newest }, previous) => {
      const held = previous?.value ?? null;
      const replyOnItsWay =
        status?.wake === 'idle' &&
        status.latestMessageId !== null &&
        status.latestMessageId > (newest ?? '') &&
        held?.wake === 'running';
      return replyOnItsWay ? held : status;
    },
  });

  /**
   * The refusal the wake line words (#1688): only a wake the owner's Retry or a stale status asked for. A status read
   * that did not answer is no command refused, so the line keeps the state it knew and the next read corrects it.
   */
  protected readonly refusedWake = computed(() =>
    this.store.wakeFailureFrom() === 'wake' ? this.store.wakeFailure() : null,
  );

  /** Since when the PM's running turn counts (`nextChatTurnClock`); kept per job across status reads. */
  protected readonly turnClock = signal<ChatTurnClock | null>(null);
  /** Rows that came in under this reader's eyes and rise into place; never the rows the thread opened with. */
  protected readonly risingIds = signal<ReadonlySet<string>>(new Set());
  /** The first reply that arrived while the reader was scrolled up, until they reach it. */
  protected readonly newReplyId = signal<string | null>(null);
  protected readonly announcement = signal<Announcement | null>(null);
  protected readonly showsComposerBox = computed(() => this.showsComposer() || this.newReplyId() !== null);
  /** Open cards this reader can answer here and has not just answered, oldest first; a member answers none. */
  private readonly waitingCardIds = computed<readonly string[]>(() =>
    this.showsComposer()
      ? this.store
          .messages()
          .flatMap(({ action }) =>
            action !== undefined &&
            waitsForAnswer(this.store.stateOf(action)) &&
            !this.store.isAnswering(action.id)
              ? [action.id]
              : [],
          )
      : [],
  );
  /** The waiting cards whose buttons the card watch last saw below the composer's top edge. */
  private readonly cardsBelow = signal<ReadonlySet<string>>(NOTHING_BELOW, { equal: haveSameIds });
  /** The one button above the composer: «Новый ответ» wins, «Нужен ваш ответ» shows once it is gone. */
  protected readonly fresh = computed<FreshCue | null>(() => {
    const reply = this.newReplyId();
    if (reply !== null) {
      return { kind: 'reply', id: reply };
    }
    const card = firstCardBelowOf(this.waitingCardIds(), this.cardsBelow());
    return card === null ? null : { kind: 'answer', id: card };
  });
  /**
   * The turn as the polite region knows it; `null` while the last status read did not answer, which says nothing of
   * the PM (only a refused wake or a failed turn is a failure of the turn).
   */
  private readonly turnPhase = computed<ChatTurnPhase | null>(() => {
    const isSending = this.store.isSending();
    if (this.store.wakeFailureFrom() === 'status') {
      return isSending ? 'sending' : null;
    }
    return chatTurnPhaseOf(
      isSending,
      chatWakeViewOf(this.shownWake(), this.refusedWake(), this.store.isWaking()),
    );
  });

  /** The slug whose thread was scrolled to its end once it arrived. */
  private scrolledFor: string | null = null;
  /**
   * The newest row the thread was placed for on open, and when; its prose rendering within `OPENING_SETTLE_MS` places
   * the thread again. `null` once the owner scrolls or types: from then on the position is theirs.
   */
  private opened: { readonly key: string | null; readonly at: number } | null = null;
  private anchor: ScrollAnchor | null = null;
  /** The newest row before a change, so a reply or a send scrolls the thread only when the reader was at its end. */
  private wasAtEnd = true;
  private newestKey: string | null = null;
  /** The newest row this view has accounted for: any PM reply after it is one that just arrived. */
  private newestSeenId: string | null = null;
  /** The turn's phase last told; `null` until the thread is on screen, so opening it says nothing. */
  private narration: ChatTurnNarration = CHAT_TURN_UNTOLD;
  /** The refused wake last said: a Retry refused again is news even when the line already said a failure. */
  private toldRefusal: object | null = null;
  private announced = 0;
  private newReplyWatch: IntersectionObserver | null = null;
  /** The button above the composer holds focus, by its own focus and blur. */
  protected cueHasFocus = false;
  private cardWatch: IntersectionObserver | null = null;
  /** The waiting cards `cardWatch` was set up for, so a render with the same cards keeps it. */
  private cardWatchKey: string | null = null;

  /** «Возобновить» on the line of a team that stopped itself (#1612): the same confirmation as in «Действия». */
  protected async resumeTeam(): Promise<void> {
    const outcome = await this.commands.resume({ slug: this.slug(), name: this.name() });
    if (outcome !== null) {
      this.teamChanged.emit();
      await this.store.refreshStatus();
    }
  }

  constructor() {
    effect((onCleanup) => {
      const slug = this.slug();
      untracked(() => {
        this.scrolledFor = null;
        this.anchor = null;
        this.newestKey = null;
        this.newestSeenId = null;
        this.narration = CHAT_TURN_UNTOLD;
        this.toldRefusal = null;
        this.announcement.set(null);
        this.turnClock.set(null);
        this.risingIds.set(new Set());
        this.forgetNewReply();
        this.forgetWaitingCards();
      });
      onCleanup(this.store.watch(slug));
    });

    this.leaveOpeningToTheReader();

    let teamSeen = untracked(() => this.store.teamChanged());
    effect(() => {
      const changed = this.store.teamChanged();
      if (changed !== teamSeen) {
        teamSeen = changed;
        untracked(() => this.teamChanged.emit());
      }
    });

    effect(() => {
      const status = this.shownWake();
      untracked(() => this.turnClock.update((clock) => nextChatTurnClock(clock, status, Date.now())));
    });

    // Before the rows are refreshed: whether the reader was at the end, read from the layout still on screen.
    effect(() => {
      const messages = this.store.messages();
      this.store.pending();
      untracked(() => {
        const end = this.end()?.nativeElement;
        this.wasAtEnd = end === undefined || this.isAtEnd(end);
        this.noteArrivedReply(messages);
      });
    });

    effect(() => {
      const phase = this.turnPhase();
      // The status is read apart from the rows: the phase counts as on screen once both are.
      const shown = this.store.status() === 'ready' && this.store.wake() !== null;
      const refused = this.refusedWake();
      // Only what the line shows as a refusal: «nothing to wake» or a PM switched off is no failure of the turn.
      const refusal =
        chatWakeViewOf(this.shownWake(), refused, this.store.isWaking()) === 'wake-failed' ? refused : null;
      untracked(() => this.tellPhase(phase, shown, refusal));
    });

    const view = inject(DOCUMENT).defaultView;
    const onResize = (): void => this.rewatch();
    view?.addEventListener('resize', onResize, { passive: true });
    inject(DestroyRef).onDestroy(() => {
      view?.removeEventListener('resize', onResize);
      this.newReplyWatch?.disconnect();
      this.cardWatch?.disconnect();
    });

    afterRenderEffect(() => {
      this.waitingCardIds();
      untracked(() => this.watchWaitingCards());
    });

    this.settleWhenTheCueGoes();

    afterRenderEffect(() => {
      const status = this.store.status();
      const slug = this.slug();
      const messages = this.store.messages();
      const pending = this.store.pending();
      untracked(() => {
        if (status !== 'ready') {
          return;
        }
        if (this.scrolledFor !== slug) {
          this.scrolledFor = slug;
          this.newestKey = newestKeyOf(messages, pending);
          this.opened = { key: this.newestKey, at: Date.now() };
          this.noteHeights();
          this.open(pending.length === 0 && messages.at(-1)?.authorKind === 'pm');
          this.observeTop();
          return;
        }
        this.watchNewReply();
        this.keepOlderPageInPlace();
        const newest = newestKeyOf(messages, pending);
        if (newest !== this.newestKey) {
          const appended = this.newestKey === null || newest === null || newest > this.newestKey;
          this.newestKey = newest;
          // The owner's own send always takes the thread to its end, wherever they were reading.
          const isOwnSend = newest !== null && pending.some((send) => send.clientKey === newest);
          if (appended && (this.wasAtEnd || isOwnSend)) {
            this.scrollToEnd();
            // A reply that came in under the reader's eyes is placed like one the thread opened with: a tall one at
            // its first line once its prose has a height (`onRendered`).
            if (newest !== null && this.risingIds().has(newest)) {
              this.opened = { key: newest, at: Date.now() };
            }
          }
        }
      });
    });

    effect((onCleanup) => {
      const sentinel = this.top()?.nativeElement;
      if (sentinel === undefined || typeof IntersectionObserver === 'undefined') {
        return;
      }
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void this.loadOlder();
        }
      });
      this.observer = observer;
      onCleanup(() => {
        observer.disconnect();
        this.observer = null;
      });
      this.observeTop();
    });

    effect((onCleanup) => this.followGrowth(this.composerBox()?.nativeElement, onCleanup));
    effect((onCleanup) => this.followGrowth(this.tail()?.nativeElement, onCleanup));
  }

  private observer: IntersectionObserver | null = null;

  /**
   * What stands under the rows can hide the thread's end: the sticky composer over it, and the turn's line that pushes
   * it down. Both may come or grow after the thread has opened (a late read, a chip, a longer draft): under a reader
   * at the end the thread then goes on to its end, so the newest row, a card's buttons and files included, stays above
   * them. A reader who scrolled up, or was put at a long reply's first line, is not moved. Only growth acts, and
   * scrolling resizes neither, so this cannot loop.
   */
  private followGrowth(box: HTMLElement | undefined, onCleanup: (cleanup: () => void) => void): void {
    if (box === undefined || typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const height = entries.at(-1)?.contentRect.height ?? 0;
      const grownBy = height - (this.heights.get(box) ?? 0);
      this.heights.set(box, height);
      const end = this.end()?.nativeElement;
      // At the end as it was before the growth, which itself now hides the end. Under a pixel is rounding.
      if (
        grownBy >= 1 &&
        this.scrolledFor === this.slug() &&
        end !== undefined &&
        this.isAtEnd(end, grownBy)
      ) {
        this.scrollToEnd();
      }
      this.rewatch();
    });
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  }

  /** The heights the opening is measured with: only what grows after it counts as growth. */
  private noteHeights(): void {
    for (const box of [this.composerBox()?.nativeElement, this.tail()?.nativeElement]) {
      if (box !== undefined) {
        const { paddingTop, paddingBottom } = getComputedStyle(box);
        this.heights.set(
          box,
          box.getBoundingClientRect().height - pixelsOf(paddingTop) - pixelsOf(paddingBottom),
        );
      }
    }
  }

  /** The server has deleted it already; the line says so without another read. */
  protected onFileRemoved(messageId: string, id: string): void {
    const now = new Date();
    this.store.updateFile(messageId, id, (file) => deletedByOwner(file, now));
  }

  /** A suggested first message, tapped: into the composer (and sent, if the switch says so). */
  protected async suggest(key: string): Promise<void> {
    const composer = this.composer();
    if (composer !== undefined) {
      await applySuggestion(composer, this.transloco.translate(key), this.suggestionAction());
    }
  }

  /** The page before the oldest row, with the row kept where it is on screen. */
  async loadOlder(): Promise<void> {
    if (
      this.scrolledFor !== this.slug() ||
      !this.store.hasOlder() ||
      this.store.olderStatus() === 'loading'
    ) {
      return;
    }
    const first = this.list()?.nativeElement.querySelector<HTMLElement>('[data-message-id]');
    this.anchor =
      first === null || first === undefined
        ? null
        : { element: first, top: first.getBoundingClientRect().top };
    await this.store.older();
  }

  private observeTop(): void {
    const sentinel = this.top()?.nativeElement;
    if (this.observer === null || sentinel === undefined || this.scrolledFor !== this.slug()) {
      return;
    }
    this.observer.disconnect();
    this.observer.observe(sentinel);
  }

  private keepOlderPageInPlace(): void {
    const anchor = this.anchor;
    if (anchor === null) {
      return;
    }
    this.anchor = null;
    // Chromium's scroll anchoring may have moved the view already: the delta is what is left to move.
    const delta = anchor.element.getBoundingClientRect().top - anchor.top;
    if (delta !== 0) {
      scrollParentOf(anchor.element).scrollTop += delta;
    }
    // A thread shorter than the screen keeps the top in view, which fires no new intersection: read on.
    const sentinel = this.top()?.nativeElement;
    if (
      sentinel !== undefined &&
      isInView(sentinel) &&
      this.store.hasOlder() &&
      this.store.olderStatus() === 'idle'
    ) {
      void this.loadOlder();
    }
  }

  /**
   * A reply's prose arrived (the renderer is lazy, so the newest row had no height when the thread was placed): a
   * newest reply rendering right after the open is placed once more, now that its height is known. A later render —
   * a reply that arrives while the owner reads — leaves the reader where they are.
   */
  protected onRendered(messageId: string): void {
    const opened = this.opened;
    if (
      opened === null ||
      this.scrolledFor !== this.slug() ||
      messageId !== opened.key ||
      messageId !== this.newestKey ||
      Date.now() - opened.at > OPENING_SETTLE_MS
    ) {
      return;
    }
    // The prose is in the row only after the next render; its height is read then.
    afterNextRender(
      () => {
        if (this.opened !== null) {
          this.open(true, 'settle');
        }
      },
      { injector: this.injector },
    );
  }

  /** The first gesture that can move the page ends the opening. Passive and outside Angular's bindings: no redraw. */
  private leaveOpeningToTheReader(): void {
    const page = inject(DOCUMENT);
    const release = (): void => {
      this.opened = null;
    };
    const gestures = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    for (const gesture of gestures) {
      page.addEventListener(gesture, release, { passive: true, capture: true });
    }
    inject(DestroyRef).onDestroy(() => {
      for (const gesture of gestures) {
        page.removeEventListener(gesture, release, { capture: true });
      }
    });
  }

  /**
   * Where the thread opens (#1643): at its end, or at the first line of a newest reply taller than the window, so the
   * owner reads it from its start. Measured against the element that really scrolls, the window or a pinned column.
   * `settle` (a reply's prose arrived after the open) moves the thread only to a first line, never to the end again:
   * the end was reached on open, and a second scroll would re-arm every card's tap guard under the owner's finger.
   */
  private open(newestIsReply: boolean, mode: 'open' | 'settle' = 'open'): void {
    const end = this.end()?.nativeElement;
    const newest = Array.from(
      this.list()?.nativeElement.querySelectorAll<HTMLElement>('[data-message-id]') ?? [],
    ).at(-1);
    if (end === undefined || newest === undefined || !newestIsReply) {
      if (mode === 'open') {
        this.scrollToEnd();
      }
      return;
    }
    const { scroller, opening } = this.measure(newest, newestIsReply);
    if (!opensAtFirstLine(opening)) {
      if (mode === 'open') {
        this.scrollToEnd();
      }
      return;
    }
    this.scrollEpoch.update((epoch) => epoch + 1);
    if (typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: openingScrollTopOf(opening) });
    }
  }

  /** `row` against the element that really scrolls it, with what the top bar and the composer cover. */
  private measure(row: HTMLElement, isReply: boolean): MeasuredRow {
    const scroller = scrollParentOf(row);
    // The document's own rect already moves with its scroll; an element scroller's does not.
    const scrollerTop = isPageScroller(scroller) ? 0 : scroller.getBoundingClientRect().top;
    return {
      scroller,
      opening: {
        newestIsReply: isReply,
        // Where the row rests: a row still rising (`.m-rise`) is drawn up to 18 px lower for a moment.
        rowTop: row.getBoundingClientRect().top - translateYOf(row) - scrollerTop + scroller.scrollTop,
        rowHeight: row.offsetHeight,
        viewportHeight: scroller.clientHeight,
        clearTop: pixelsOf(getComputedStyle(row).scrollMarginTop),
        coveredBottom: this.coveredBottom(),
        scrollHeight: scroller.scrollHeight,
      },
    };
  }

  /**
   * What covers the bottom of the scroller: the sticky composer with its band, lifted over the phone's tab bar; with no
   * composer (a member), the tab bar alone, which `.thread__end` carries as its bottom scroll margin.
   */
  private coveredBottom(): number {
    const composer = this.composerBox()?.nativeElement;
    if (composer !== undefined) {
      return composer.offsetHeight + pixelsOf(getComputedStyle(composer).bottom);
    }
    const end = this.end()?.nativeElement;
    return end === undefined ? 0 : pixelsOf(getComputedStyle(end).scrollMarginBottom);
  }

  /** `coveredBottom()` as it is without the button in the band: whether a card shows must not hang on the cue itself. */
  private coveredWithoutCue(): number {
    return this.coveredBottom() - (this.cueBox()?.nativeElement.offsetHeight ?? 0);
  }

  /**
   * Whether the reader is at the end: the end marker shows above what covers the scroller's bottom, give or take
   * `AT_END_TOLERANCE_PX` of rounding. `uncovered` leaves that much of the cover out (the composer's own growth). A
   * layout without heights (a hidden tab, a spec) counts as at the end.
   */
  private isAtEnd(end: HTMLElement, uncovered = 0): boolean {
    const scroller = scrollParentOf(end);
    const view = isPageScroller(scroller)
      ? { top: 0, bottom: scroller.ownerDocument.defaultView?.innerHeight ?? 0 }
      : scroller.getBoundingClientRect();
    if (view.bottom - view.top <= 0) {
      return true;
    }
    const rect = end.getBoundingClientRect();
    const visibleBottom = view.bottom - Math.max(0, this.coveredBottom() - uncovered);
    return rect.bottom >= view.top && rect.top <= visibleBottom + AT_END_TOLERANCE_PX;
  }

  protected toFresh(cue: FreshCue): void {
    if (cue.kind === 'reply') {
      this.toNewReply();
    } else {
      this.toWaitingCard(cue.id);
    }
  }

  /**
   * «Нужен ваш ответ»: to the card, its buttons a breath above the composer; a card that does not fit comes a screen at
   * a time, and the button stays until its end. At once and with the tap guard re-armed, as «Новый ответ» does. Focus
   * goes to the card, not to «Да», so no key press lands on an answer unread.
   */
  private toWaitingCard(id: string): void {
    const buttons = this.answerButtonsOf(id);
    const lowest = buttons.reduce<HTMLElement | null>(
      (low, button) =>
        low === null || button.getBoundingClientRect().bottom > low.getBoundingClientRect().bottom
          ? button
          : low,
      null,
    );
    const card = this.cardHostOf(id);
    if (lowest === null || card === null) {
      return;
    }
    const scroller = scrollParentOf(lowest);
    const scrollerTop = isPageScroller(scroller) ? 0 : scroller.getBoundingClientRect().top;
    const offset = scroller.scrollTop - scrollerTop;
    const margins = getComputedStyle(card);
    const othersBelow = new Set([...this.cardsBelow()].filter((other) => other !== id));
    const cueStays = firstCardBelowOf(this.waitingCardIds(), othersBelow) !== null;
    const { top, showsButtons } = cardJumpOf({
      cardTop: card.getBoundingClientRect().top + offset,
      buttonsBottom: lowest.getBoundingClientRect().bottom + offset,
      scrollTop: scroller.scrollTop,
      viewportHeight: scroller.clientHeight,
      coveredTop: pixelsOf(margins.scrollMarginTop),
      coveredBottom: this.coveredBottom(),
      coveredAtButtons: cueStays ? this.coveredBottom() : this.coveredWithoutCue(),
      breath: pixelsOf(margins.scrollMarginBottom),
    });
    if (showsButtons) {
      // Gone at once, not a frame later when the watch reports: another card below may take the button over.
      this.cardsBelow.set(othersBelow);
    }
    this.scrollEpoch.update((epoch) => epoch + 1);
    if (typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top });
    }
    this.cards()
      .find((card) => card.action().id === id)
      ?.focus();
  }

  private cardHostOf(id: string): HTMLElement | null {
    const hosts = this.list()?.nativeElement.querySelectorAll<HTMLElement>('[data-action-id]') ?? [];
    return Array.from(hosts).find((host) => host.dataset['actionId'] === id) ?? null;
  }

  /** The card's answer buttons, by the kit's own card-action slot: what must show above the composer. */
  private answerButtonsOf(id: string): HTMLElement[] {
    return Array.from(this.cardHostOf(id)?.querySelectorAll<HTMLElement>('[tc-card-action]') ?? []);
  }

  /**
   * The button may go while it has focus (the reader scrolled to what it leads to, the card was answered or expired):
   * focus then moves to what it led to instead of falling back to the page. `cueHasFocus` with nothing focused after
   * the render is the focus it took along. Without the button the band is shorter, so what lay under a finger may have
   * moved: cards wait again, whatever took the button away.
   */
  private settleWhenTheCueGoes(): void {
    let shown: FreshCue | null = null;
    afterRenderEffect(() => {
      const cue = this.fresh();
      untracked(() => {
        const gone = cue === null ? shown : null;
        shown = cue;
        if (gone === null) {
          return;
        }
        this.scrollEpoch.update((epoch) => epoch + 1);
        if (!this.cueHasFocus) {
          return;
        }
        this.cueHasFocus = false;
        const { activeElement, body } = this.page;
        if (activeElement === null || activeElement === body) {
          this.focusCueTarget(gone);
        }
      });
    });
  }

  /** Chromium fires blur while it removes a focused element, others fire none: only a button that stays lost its focus. */
  protected onCueBlur(event: FocusEvent): void {
    const button = event.currentTarget;
    queueMicrotask(() => {
      if (button instanceof Element && button.isConnected && this.page.activeElement !== button) {
        this.cueHasFocus = false;
      }
    });
  }

  private focusCueTarget(cue: FreshCue): void {
    if (cue.kind === 'answer') {
      this.cards()
        .find((card) => card.action().id === cue.id)
        ?.focus();
      return;
    }
    const row = this.rowOf(cue.id);
    if (row !== null) {
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
    }
  }

  /**
   * «Новый ответ»: to the first line of the reply that came while the owner read above, measured as the opening is.
   * At once, not smoothly: a card's tap guard is re-armed for the jump, and a glide could outlast it. Focus goes to the
   * reply, since the button it was on is gone.
   */
  protected toNewReply(): void {
    const id = this.newReplyId();
    const row = id === null ? null : this.rowOf(id);
    this.forgetNewReply();
    if (row === null) {
      return;
    }
    const { scroller, opening } = this.measure(row, true);
    this.scrollEpoch.update((epoch) => epoch + 1);
    if (typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: firstLineScrollTopOf(opening) });
    }
    row.tabIndex = -1;
    row.focus({ preventScroll: true });
  }

  private rowOf(id: string): HTMLElement | null {
    const rows = this.list()?.nativeElement.querySelectorAll<HTMLElement>('[data-message-id]') ?? [];
    return Array.from(rows).find((row) => row.dataset['messageId'] === id) ?? null;
  }

  /**
   * A new PM reply at the end of the thread, seen before the rows are drawn: under a reader at the end it rises into
   * place, under one who scrolled up it waits behind «Новый ответ». The rows the thread opened with and older pages
   * are never news.
   */
  private noteArrivedReply(messages: readonly Pick<ChatMessageView, 'id' | 'authorKind'>[]): void {
    const seen = this.newestSeenId;
    this.newestSeenId = messages.at(-1)?.id ?? seen;
    if (this.scrolledFor !== this.slug()) {
      return;
    }
    // Ids ascend: everything after the newest row accounted for is new, an owner's row after a reply included.
    const replies = messages.filter((message) => message.id > (seen ?? '') && message.authorKind === 'pm');
    const first = replies[0];
    if (first === undefined) {
      return;
    }
    this.narration = closeChatTurn(this.narration);
    if (this.wasAtEnd) {
      this.risingIds.update((ids) => new Set([...ids, ...replies.map((reply) => reply.id)]));
      this.announce('answered');
      return;
    }
    if (this.newReplyId() === null) {
      this.newReplyId.set(first.id);
    }
    this.announce('new-reply');
  }

  /**
   * Drops «Новый ответ» once the reply's first line shows above the composer, however the reader got there. Set up
   * after the render that drew the button, so the composer's height with it is the one left out.
   */
  private watchNewReply(): void {
    const id = this.newReplyId();
    if (id === null || this.newReplyWatch !== null || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const row = this.rowOf(id);
    if (row === null) {
      return;
    }
    const covered = this.coveredBottom();
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          this.forgetNewReply();
          // The band shrinks without the button, so what lay under the finger may move: cards wait again before a tap.
          this.scrollEpoch.update((epoch) => epoch + 1);
        }
      },
      { rootMargin: `0px 0px -${String(Math.max(0, Math.round(covered)))}px 0px` },
    );
    this.newReplyWatch = watch;
    watch.observe(row);
  }

  /** The composer or the window changed size: what the composer covers changed, and the watches' margins with it. */
  private rewatch(): void {
    if (this.newReplyWatch !== null) {
      this.newReplyWatch.disconnect();
      this.newReplyWatch = null;
      this.watchNewReply();
    }
    if (this.cardWatch !== null) {
      this.cardWatchKey = null;
      this.watchWaitingCards();
    }
  }

  /**
   * Notes which waiting cards have their buttons below the composer's top edge, however the reader moves; set up again
   * when the cards or the composer's height change. The area reaches far above the view (`CARD_WATCH_REACH_PX`), so a
   * card above the view counts as seen and gives no cue. The known state is kept while a new watch starts, so the
   * button's own arrival, which grows the band and sets the watch up again, never blinks it: a taller band covers more,
   * so a card below stays below, and one in view needs no button, so the band cannot shrink it back out of view.
   */
  private watchWaitingCards(): void {
    const ids = this.waitingCardIds();
    const key = ids.join(' ');
    if (key === this.cardWatchKey && this.cardWatch !== null) {
      return;
    }
    this.cardWatch?.disconnect();
    this.cardWatch = null;
    this.cardWatchKey = key;
    const targets = new Map<Element, string>();
    for (const id of ids) {
      for (const button of this.answerButtonsOf(id)) {
        targets.set(button, id);
      }
    }
    const first = targets.keys().next().value;
    if (first === undefined || typeof IntersectionObserver === 'undefined') {
      this.cardsBelow.set(NOTHING_BELOW);
      return;
    }
    const scroller = scrollParentOf(first);
    const covered = Math.max(0, Math.round(this.coveredWithoutCue()));
    const below = new Map<Element, boolean>();
    const watch = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const freeBottom = entry.rootBounds?.bottom;
          below.set(
            entry.target,
            freeBottom !== undefined && isBelowFreeArea(entry.boundingClientRect.bottom, freeBottom),
          );
        }
        const belowIds = [...below].flatMap(([button, isBelow]) => {
          const id = isBelow ? targets.get(button) : undefined;
          return id === undefined ? [] : [id];
        });
        this.cardsBelow.set(new Set(belowIds));
      },
      {
        root: isPageScroller(scroller) ? null : scroller,
        rootMargin: `${String(CARD_WATCH_REACH_PX)}px 0px -${String(covered)}px 0px`,
        threshold: [0, 1],
      },
    );
    this.cardWatch = watch;
    for (const button of targets.keys()) {
      watch.observe(button);
    }
  }

  private forgetWaitingCards(): void {
    this.cardWatch?.disconnect();
    this.cardWatch = null;
    this.cardWatchKey = null;
    this.cardsBelow.set(NOTHING_BELOW);
  }

  private forgetNewReply(): void {
    this.newReplyWatch?.disconnect();
    this.newReplyWatch = null;
    this.newReplyId.set(null);
  }

  /** Says a change of the turn once (`narrateChatTurn`); nothing before the thread and its status are on screen. */
  private tellPhase(phase: ChatTurnPhase | null, shown: boolean, refusal: object | null): void {
    if (!shown) {
      return;
    }
    const isNewRefusal = refusal !== null && refusal !== this.toldRefusal;
    this.toldRefusal = refusal;
    if (isNewRefusal && this.narration.last !== null) {
      this.narration = { told: 'failed', last: 'failed' };
      this.announce('failed');
      return;
    }
    const { next, say } = narrateChatTurn(this.narration, phase);
    this.narration = next;
    if (say !== null && say !== 'none') {
      this.announce(say);
    }
  }

  private announce(what: ChatAnnouncement): void {
    this.announced += 1;
    this.announcement.set({ key: CHAT_ANNOUNCEMENT_KEYS[what], n: this.announced });
  }

  /** The scroller's own end, not `#end` aligned to the window's bottom, where the sticky composer covers it. */
  private scrollToEnd(): void {
    const end = this.end()?.nativeElement;
    if (end === undefined) {
      return;
    }
    // Every card on screen may have moved under the finger: each ignores taps for its guard time again.
    this.scrollEpoch.update((epoch) => epoch + 1);
    const scroller = scrollParentOf(end);
    if (typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: scroller.scrollHeight });
    }
  }
}

function viewOf(send: PendingSend): ChatMessageView {
  return {
    id: send.clientKey,
    authorKind: 'owner',
    body: send.body,
    createdAt: send.startedAt,
    attachments: send.files,
  };
}

/** The vertical shift a running transform gives `element` now (the computed `matrix(…)`/`matrix3d(…)`); 0 for none. */
function translateYOf(element: HTMLElement): number {
  const transform = getComputedStyle(element).transform;
  const values = /^matrix(3d)?\(([^)]*)\)$/.exec(transform);
  if (values === null) {
    return 0;
  }
  const numbers = (values[2] ?? '').split(',').map((value) => Number.parseFloat(value));
  const shift = values[1] === '3d' ? numbers[13] : numbers[5];
  return shift !== undefined && Number.isFinite(shift) ? shift : 0;
}

/** Whether `scroller` is the page's own scrolling, not an element's (a pinned column). */
function isPageScroller(scroller: Element): boolean {
  return (
    scroller === scroller.ownerDocument.scrollingElement ||
    scroller === scroller.ownerDocument.documentElement
  );
}

function haveSameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

/** A computed length in pixels; 0 for `auto` or a layout that computes none (a spec). */
function pixelsOf(length: string): number {
  const pixels = Number.parseFloat(length);
  return Number.isFinite(pixels) ? pixels : 0;
}

/** The key of the last row: a pending send after every stored message, else the newest message's id. */
function newestKeyOf(messages: readonly { id: string }[], pending: readonly PendingSend[]): string | null {
  return pending.at(-1)?.clientKey ?? messages.at(-1)?.id ?? null;
}

/** Whether `element` sits inside the window's visible area (a hidden layout, as in a spec, counts as in view). */
function isInView(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  const height = element.ownerDocument.defaultView?.innerHeight ?? 0;
  return height === 0 || (rect.bottom >= 0 && rect.top <= height);
}
