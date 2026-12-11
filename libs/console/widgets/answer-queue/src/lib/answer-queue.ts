import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
  type WritableSignal,
} from '@angular/core';
import { AnsweredItems } from '@console/entities/project';
import {
  answerStampOf,
  isOptionCard,
  QuestionCard,
  type QuestionItem,
  STAMP_HOLD_MS,
} from '@console/entities/question';
import { type AnswerGiven, answerAnnouncementOf, AnswerQuestion } from '@console/features/answer-question';
import {
  type DesignOpenRequest,
  DesignViewer,
  QuestionDesignPreviews,
} from '@console/features/design-viewer';
import { TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import {
  Button,
  type CardStamp,
  DIALOG_DATA,
  DialogRef,
  isPhoneSignal,
  Meter,
  Sheet,
  SheetCloseGuard,
  SheetFooter,
  StateBlock,
} from '@console/shared/ui';
import {
  type AnswerQueueSource,
  currentOf,
  endOf,
  isThrough,
  passOver,
  progressOf,
  type QueueEntry,
  queueKeyOf,
  queueOf,
  type QueueState,
  settle,
  skippedItemsOf,
} from './answer-queue.model';

export interface AnswerQueueData {
  readonly source: AnswerQueueSource;
  /** The set, fixed now (UX spec §4.1): the list's answerable items in its order, or the receipt's rest. */
  readonly items: readonly QuestionItem[];
  /** The sheet's subtitle, «2 из 5»; the queue keeps it current, and empty on the end screen. */
  readonly position: WritableSignal<string>;
}

type Phase = 'card' | 'stamp' | 'end';

let nextQueueId = 0;

/**
 * «Ответить по очереди» (#1323, UX spec §4): one waiting item after another in a kit `Sheet`, then the clear desk or
 * what is left. The full layer on the phone (Закрыть · «По очереди» with «2 из 5» · Пропустить), the wide dialog on
 * the Mac with «Пропустить» in its footer. Each card is the list's own card with its own answers: an answer stamps it
 * for `STAMP_HOLD_MS`, the item turns into a receipt in the list behind, and the next card takes focus on its title.
 * The set is a snapshot, so the count never jumps; an item that vanished meanwhile is passed over and said so, and
 * what arrived meanwhile is offered at the end. Nothing here writes but the card's own answer.
 */
@Component({
  selector: 'tc-answer-queue',
  imports: [
    AnswerQuestion,
    Button,
    Meter,
    NgTemplateOutlet,
    QuestionCard,
    QuestionDesignPreviews,
    SheetFooter,
    StateBlock,
    TranslocoPipe,
  ],
  templateUrl: './answer-queue.html',
  styleUrl: './answer-queue.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-answer-queue', '[class.tc-answer-queue--full]': 'isPhone' },
})
export class AnswerQueue {
  private readonly data = inject<AnswerQueueData>(DIALOG_DATA);
  private readonly ref = inject<DialogRef<void>>(DialogRef);
  private readonly sheet = inject(Sheet);
  private readonly guard = inject(SheetCloseGuard);
  private readonly answeredItems = inject(AnsweredItems);
  private readonly transloco = inject(TranslocoService);
  private readonly viewer = inject(DesignViewer);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  /** Fixed at open, as the sheet's presentation is. */
  protected readonly isPhone = isPhoneSignal()();

  private readonly source = this.data.source;
  protected readonly positionId = `tc-answer-queue-position-${nextQueueId++}`;
  protected readonly state = signal<QueueState>(queueOf(this.data.items));
  protected readonly phase = signal<Phase>('card');
  protected readonly stamp = signal<CardStamp | null>(null);
  protected readonly announcement = signal('');
  /** Every item any queue of this sheet has offered: anything else the list gains arrived meanwhile. */
  private readonly seenKeys = new Set(this.data.items.map(queueKeyOf));
  /** The list's read count when the queue opened: only a later read can say an item vanished or arrived. */
  private readonly openedAtLoad = this.source.loads();
  private readonly answerQuestion = viewChild(AnswerQuestion);
  /** The card's answer row, pinned in the footer (UX §4.2, design mac-05) rather than under a long card. */
  protected readonly answerActions = computed(() => this.answerQuestion()?.actions() ?? null);
  private isAskingToLeave = false;
  private stampTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly liveItems = computed(
    () => new Map(this.source.queueItems().map((item) => [queueKeyOf(item), item])),
  );
  private readonly hasFreshRead = computed(() => this.source.loads() > this.openedAtLoad);

  /** The entry on screen, as one-element list so a new key renders a new card (and plays its entrance). */
  protected readonly cards = computed((): readonly { key: string; item: QuestionItem }[] => {
    const entry = currentOf(this.state());
    if (entry === null || this.phase() === 'end') {
      return [];
    }
    // The list's current copy while it has one: an item changed while waiting shows its current text (UX §4.3).
    return [{ key: entry.key, item: this.liveItems().get(entry.key) ?? entry.item }];
  });
  protected readonly progress = computed(() => progressOf(this.state()));
  /** The meter counts what is done; the stamped card counts as done while its stamp holds. */
  protected readonly done = computed(() => this.progress().pos - 1 + (this.phase() === 'stamp' ? 1 : 0));
  protected readonly positionText = computed(() =>
    this.transloco.translate('queue.position', this.progress()),
  );
  /** Waiting items the list gained since the queue opened (UX spec §4.4). */
  protected readonly arrivals = computed((): readonly QuestionItem[] =>
    this.hasFreshRead()
      ? this.source.queueItems().filter((item) => !this.seenKeys.has(queueKeyOf(item)))
      : [],
  );
  protected readonly end = computed(() => endOf(this.state(), this.arrivals().length));
  protected readonly isCardPhase = computed(() => this.phase() !== 'end');

  constructor() {
    this.syncPosition();
    // Back, Escape, the scrim and «Закрыть» ask first over an unsent choice (UX spec §4.4).
    this.ref.disableClose = true;
    this.guard.intercept(() => void this.requestClose());
    inject(DestroyRef).onDestroy(() => {
      if (this.stampTimer !== null) {
        clearTimeout(this.stampTimer);
      }
      this.data.position.set('');
    });
    afterNextRender(() => this.describeTitle(), { injector: this.injector });
  }

  /** Closes the queue, after «Выйти без ответа?» when the card on screen holds a choice or a comment not sent. */
  async requestClose(): Promise<void> {
    if (this.isAskingToLeave) {
      return;
    }
    if (this.phase() === 'card' && this.answerQuestion()?.hasUnsent() === true) {
      this.isAskingToLeave = true;
      const t = (key: string): string => this.transloco.translate(key);
      let isLeaving: boolean;
      try {
        isLeaving = await this.sheet.confirm({
          title: t('queue.leave.title'),
          message: t('queue.leave.message'),
          confirmLabel: t('queue.leave.ok'),
          cancelLabel: t('queue.leave.stay'),
        });
      } finally {
        this.isAskingToLeave = false;
      }
      if (!isLeaving) {
        return;
      }
    }
    this.ref.close();
  }

  protected skip(): void {
    if (this.phase() !== 'card') {
      return;
    }
    this.advance('skipped', '');
  }

  /**
   * The card's answer is recorded: its stamp holds, then the next card. The list behind is read again meanwhile, so
   * the next card knows whether its item still waits and the end knows what arrived.
   */
  protected onAnswered(given: AnswerGiven): void {
    if (this.phase() !== 'card') {
      return;
    }
    const answered = answerAnnouncementOf(given, (key, params) => this.transloco.translate(key, params));
    this.announcement.set(answered);
    this.stamp.set(answerStampOf(given.response.command));
    this.phase.set('stamp');
    void this.source.reload();
    this.stampTimer = setTimeout(() => {
      this.stampTimer = null;
      this.advance('answered', answered);
    }, STAMP_HOLD_MS);
  }

  /** The card asked for a fresh list (its item changed or was answered elsewhere): an item now gone is passed over. */
  protected async onRefreshRequested(): Promise<void> {
    await this.source.reload();
    const entry = currentOf(this.state());
    if (this.phase() === 'card' && entry !== null && this.isGone(entry)) {
      this.land(this.state(), []);
    }
  }

  /** The stamp's card stays put only for an option card: its choices are what the stamp seals (as on the list). */
  protected hasControls(item: QuestionItem): boolean {
    return this.phase() === 'card' || isOptionCard(item);
  }

  /**
   * A design card's preview or «Все экраны» (UX spec §4.1: designs come with their previews): the viewer over the
   * queue, on that screen or mode. Its answers stay on the card here, so the viewer carries none; closing it returns
   * focus to the preview.
   */
  protected openDesign(item: QuestionItem, request: DesignOpenRequest): void {
    this.viewer.open({
      slug: item.project.slug,
      issue: item.number,
      title: item.context?.summary ?? item.title,
      ...request,
    });
  }

  /** «Пройти пропущенные» or «Ответить и на них»: a new queue of just those, in the same sheet. */
  protected restart(items: readonly QuestionItem[]): void {
    for (const item of items) {
      this.seenKeys.add(queueKeyOf(item));
    }
    this.land(queueOf(items), []);
  }

  protected skippedItems(): readonly QuestionItem[] {
    return skippedItemsOf(this.state());
  }

  protected close(): void {
    this.ref.close();
  }

  private advance(status: 'answered' | 'skipped', said: string): void {
    this.land(settle(this.state(), status), said === '' ? [] : [said]);
  }

  /**
   * Shows the entry `state` stands on, or the first after it that still waits, or the end; focus goes to the new
   * card's title, or to the end screen. `said`: what to announce before where the queue goes.
   */
  private land(state: QueueState, said: readonly string[]): void {
    const { state: next, gone } = passOver(state, (entry) => this.isGone(entry));
    this.state.set(next);
    this.stamp.set(null);
    const lines = [
      ...said,
      ...gone.map((entry) => this.transloco.translate('queue.goneSkipped', { n: entry.item.number })),
    ];
    if (isThrough(next)) {
      this.phase.set('end');
      this.syncPosition();
      // One more read, so the end knows what arrived while the owner answered.
      void this.source.reload();
      this.announcement.set(lines.join(' '));
      afterNextRender(() => this.focus('[data-testid="queue-end"]'), { injector: this.injector });
      return;
    }
    this.phase.set('card');
    this.syncPosition();
    const { pos, total } = progressOf(next);
    const current = currentOf(next);
    const title = current === null ? '' : (current.item.context?.summary ?? current.item.title);
    lines.push(this.transloco.translate('queue.announceNext', { pos, total, title }));
    this.announcement.set(lines.join(' '));
    afterNextRender(
      () => {
        this.describeTitle();
        this.focus('[tc-card-title]');
      },
      { injector: this.injector },
    );
  }

  /**
   * Vanished while waiting its turn: answered from this device elsewhere, or no longer in a fresh read of the list
   * that covered its project. A project the read did not reach says nothing about its items.
   */
  private isGone(entry: QueueEntry): boolean {
    const { slug } = entry.item.project;
    if (this.answeredItems.has(slug, entry.item.number)) {
      return true;
    }
    return this.hasFreshRead() && this.source.readSlugs().has(slug) && !this.liveItems().has(entry.key);
  }

  private syncPosition(): void {
    this.data.position.set(this.phase() === 'end' ? '' : this.positionText());
  }

  /** The card title's description is «2 из 5», so the place is read with the title when focus lands (UX spec §8). */
  private describeTitle(): void {
    this.host.nativeElement
      .querySelector('[tc-card-title]')
      ?.setAttribute('aria-describedby', this.positionId);
  }

  private focus(selector: string): void {
    this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus();
  }
}
