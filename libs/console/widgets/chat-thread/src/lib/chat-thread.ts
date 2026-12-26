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
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  ChatActionCard,
  ChatMessageRow,
  ChatStore,
  chatFailureKeyOf,
  type ChatMessageView,
  type PendingSend,
} from '@console/entities/chat';
import { SendMessage } from '@console/features/send-message';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { ActionChip, Button, PinnedColumn, Spinner, StateBlock, ToggleChipGroup } from '@console/shared/ui';
import {
  applySuggestion,
  canApplySuggestion,
  CHAT_SUGGESTION_ACTION,
  CHAT_SUGGESTION_KEYS,
  type ChatSuggestionAction,
} from './chat-suggestions';
import { ChatWakeLine, chatResumeHintOf, type ChatPauseLine } from './chat-wake-line';
import { openingScrollTopOf, opensAtFirstLine, type ThreadOpening } from './thread-opening';

/** How long after the open a newest reply's render still counts as part of it (a lazy chunk on a slow line). */
const OPENING_SETTLE_MS = 5_000;

/** The element whose `scrollTop` moves `element`: the nearest scrolling ancestor, else the document's. */
function scrollParentOf(element: HTMLElement): Element {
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

/**
 * The project's PM chat (#17): the thread oldest to newest with the newest at the bottom on open (a long newest reply
 * opens at its first line, #1643), older pages when the top comes into view (the scroll position kept), the one wake
 * line under the last message, and the composer.
 * Composes `ChatStore`, `ChatMessageRow`, `ChatWakeLine` and `SendMessage`; the store is provided here, so the
 * composer and the rows share one thread. A member reads and never writes: the composer is hidden by `canWrite` or
 * after the Worker's 403. An empty thread offers suggested first messages over the composer (#1532). A PM reply's
 * action card (#1553) sits under it; its buttons are the owner's alone, by the same rule as the composer.
 */
@Component({
  selector: 'tc-chat-thread',
  imports: [
    ActionChip,
    Button,
    ChatActionCard,
    ChatMessageRow,
    ChatWakeLine,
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
  /** Counts the thread's own scrolls; the cards re-arm their tap guard on each. */
  protected readonly scrollEpoch = signal(0);
  private readonly composerBox = viewChild<ElementRef<HTMLElement>>('composerBox');
  private readonly transloco = inject(TranslocoService);
  private readonly injector = inject(Injector);

  readonly slug = input.required<string>();
  /** The project's display name, for the composer's placeholder and the paused lines. */
  readonly name = input.required<string>();
  /** `false` for a member of the project's account: the thread is read-only for them. */
  readonly canWrite = input(true);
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
  protected readonly pendingViews = computed(() =>
    this.store.pending().map((send) => ({ send, view: viewOf(send) })),
  );
  protected readonly failureKey = computed(() => {
    const failure = this.store.failure();
    return failure === null ? 'jobs.err.error' : chatFailureKeyOf(failure);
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

  constructor() {
    effect((onCleanup) => {
      const slug = this.slug();
      untracked(() => {
        this.scrolledFor = null;
        this.anchor = null;
        this.newestKey = null;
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

    // Before the rows are refreshed: whether the reader was at the end, read from the layout still on screen.
    effect(() => {
      this.store.messages();
      this.store.pending();
      untracked(() => {
        const end = this.end()?.nativeElement;
        this.wasAtEnd = end === undefined || isInView(end);
      });
    });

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
          this.open(pending.length === 0 && messages.at(-1)?.authorKind === 'pm');
          this.observeTop();
          return;
        }
        this.keepOlderPageInPlace();
        const newest = newestKeyOf(messages, pending);
        if (newest !== this.newestKey) {
          const appended = this.newestKey === null || newest === null || newest > this.newestKey;
          this.newestKey = newest;
          if (appended && this.wasAtEnd) {
            this.scrollToEnd();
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

    effect((onCleanup) => this.followComposer(onCleanup));
  }

  private observer: IntersectionObserver | null = null;

  /**
   * The composer is sticky over the thread's end: when it grows (a chip, a longer draft, an error line) under a reader
   * at the end, the thread goes on to its end so the newest row, a card's buttons included, stays above it. A reader
   * who scrolled up is not moved. Only growth acts, and scrolling never resizes the composer, so this cannot loop.
   */
  private followComposer(onCleanup: (cleanup: () => void) => void): void {
    const box = this.composerBox()?.nativeElement;
    if (box === undefined || typeof ResizeObserver === 'undefined') {
      return;
    }
    let height: number | null = null;
    const observer = new ResizeObserver((entries) => {
      const next = entries.at(-1)?.contentRect.height ?? height;
      const grew = height !== null && next !== null && next > height;
      height = next;
      const end = this.end()?.nativeElement;
      if (grew && this.scrolledFor === this.slug() && end !== undefined && isInView(end)) {
        this.scrollToEnd();
      }
    });
    observer.observe(box);
    onCleanup(() => observer.disconnect());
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
    const scroller = scrollParentOf(end);
    // The document's own rect already moves with its scroll; an element scroller's does not.
    const scrollerTop =
      scroller === scroller.ownerDocument.scrollingElement ||
      scroller === scroller.ownerDocument.documentElement
        ? 0
        : scroller.getBoundingClientRect().top;
    const composer = this.composerBox()?.nativeElement;
    const opening: ThreadOpening = {
      newestIsReply,
      rowTop: newest.getBoundingClientRect().top - scrollerTop + scroller.scrollTop,
      rowHeight: newest.offsetHeight,
      viewportHeight: scroller.clientHeight,
      clearTop: pixelsOf(getComputedStyle(newest).scrollMarginTop),
      coveredBottom:
        composer === undefined ? 0 : composer.offsetHeight + pixelsOf(getComputedStyle(composer).bottom),
      scrollHeight: scroller.scrollHeight,
    };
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
  return { id: send.clientKey, authorKind: 'owner', body: send.body, createdAt: send.startedAt };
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
