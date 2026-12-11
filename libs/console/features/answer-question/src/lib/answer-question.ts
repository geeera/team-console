import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  TemplateRef,
  untracked,
  viewChild,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { RouterLink } from '@angular/router';
import {
  type AnsweredChange,
  AnsweredItems,
  NeedsYouCounts,
  ProjectSetupLink,
} from '@console/entities/project';
import { categoriesOfItem, isOptionCard, QuestionItem } from '@console/entities/question';
import { LocalTimePipe, TranslocoPipe, TranslocoService } from '@console/shared/i18n';
import { Button, ButtonVariant, Callout, Icon, Sheet, StateBlock } from '@console/shared/ui';
import {
  ANSWER_REPLAY_WINDOW_MS,
  type AnswerCommand,
  type AnswerRequest,
  type AnswerResponse,
  type OwnerCategory,
  type OwnerQuestionDto,
} from '@shared/contracts';
import { NEEDS_REASON, sensitiveCategoriesOf } from '@shared/owner-grammar';
import {
  AnswerClient,
  AnswerFailure,
  answerRequestOf,
  type AnswerResult,
  type DecisionRefusal,
} from './answer.client';
import {
  DECISION_CONFIRM_EFFECT_ID,
  DecisionConfirmData,
  decisionConfirmTitleKey,
  DecisionConfirmSheet,
} from './decision-confirm-sheet';
import { OptionAnswer } from './option-answer';
import { changesOf, decisionChoicesOf, type Overrides } from './option-choices';
import { ReasonCommand, ReasonSheet, ReasonSheetData } from './reason-sheet';

/** The longest `Retry-After` of `answer-in-progress` the card waits out on its own before it asks the owner. */
export const IN_PROGRESS_MAX_WAIT_S = 5;

const VARIANTS: Readonly<Record<AnswerCommand, ButtonVariant>> = {
  approve: 'primary',
  go: 'primary',
  done: 'primary',
  reject: 'secondary',
  'no-go': 'secondary',
  override: 'quiet',
};

export interface AnswerGiven {
  readonly item: QuestionItem;
  readonly response: AnswerResponse;
  /**
   * #1323: an option card's approve, with the questions answered otherwise than recommended (empty: «Как
   * рекомендовано»); `null` for any other answer.
   */
  readonly changes: readonly AnsweredChange[] | null;
}

/** An option card the item is (#1323): its questions and the revision an answer binds to. */
interface OptionCard {
  readonly questions: readonly OwnerQuestionDto[];
  readonly revision: string;
}

/** The safety banners of an option card (UX spec §6.1); both take focus on their heading. */
type DecisionBanner =
  | { readonly kind: 'changed' }
  | { readonly kind: 'already'; readonly at: string | null; readonly url: string | null };

/** An answer the card sent, with when (`Date.now()`) it was first sent: the endpoint's record dates from then. */
interface SentAnswer {
  readonly request: AnswerRequest;
  readonly firstSentAt: number;
  /** A console-tracker decision's `Idempotency-Key`: a repeat sends it again, never a second decision. */
  readonly idempotencyKey: string;
  /** The console ask the decision answered when it was first sent; a repeat names the same one. */
  readonly askId: number | null;
}

/**
 * Whether a tap repeats the answer last sent. For a console-tracker item the ask counts too (#457): an answer to a
 * newer ask is a new decision with a new key, never a replay of the one given to the ask before it.
 */
function isSameRequest(last: SentAnswer, request: AnswerRequest, askId: number | null): boolean {
  const sent = last.request;
  return (
    sent.command === request.command &&
    (sent.text ?? '') === (request.text ?? '') &&
    sent.ownerSaid === request.ownerSaid &&
    // #1323: another choice, another revision or a confirmation given since is a new decision.
    JSON.stringify(sent.decision ?? null) === JSON.stringify(request.decision ?? null) &&
    last.askId === askId
  );
}

let nextAnswerId = 0;

function isReasonCommand(command: AnswerCommand): command is ReasonCommand {
  return NEEDS_REASON.has(command);
}

/**
 * The answers a card offers — exactly the item's `allowedCommands` — and the way to give one (#16): one tap for
 * approve and done; a confirmation for go; a written reason for reject, no-go and override (which is also
 * override's confirmation); and, on an item whose author is not trusted, a warning to confirm first, whatever the
 * answer. No optimistic update: the card stays until the endpoint has recorded the answer, and on failure it
 * stays with the reason. A repeat (double tap, Retry) sends the same request, so the endpoint replays instead of
 * posting twice. The endpoint replays only within `ANSWER_REPLAY_WINDOW_MS` of the write, so a repeat sent later than
 * that after the first attempt re-reads the item first (#120): the answer already on GitHub is shown as answered, an
 * item that no longer takes it says so, and only an item still waiting gets the answer posted, once.
 */
@Component({
  selector: 'tc-answer-question',
  imports: [
    Button,
    Callout,
    Icon,
    LocalTimePipe,
    NgTemplateOutlet,
    OptionAnswer,
    ProjectSetupLink,
    RouterLink,
    StateBlock,
    TranslocoPipe,
  ],
  template: `
    @if (option(); as option) {
      @if (banner(); as banner) {
        <section
          tc-callout
          class="answer__banner"
          data-testid="decision-banner"
          role="alert"
          [attr.data-banner]="banner.kind"
          [tone]="banner.kind === 'changed' ? 'warning' : 'neutral'"
          [attr.aria-labelledby]="bannerId"
        >
          <h3 tc-callout-title [id]="bannerId" tabindex="-1">
            {{ 'answer.decision.' + banner.kind + '.title' | transloco }}
          </h3>
          @if (banner.kind === 'changed') {
            <p>{{ 'answer.decision.changed.body' | transloco }}</p>
          } @else {
            <p>
              @if (banner.at; as at) {
                {{ 'answer.decision.already.bodyAt' | transloco: { time: at | localTime } }}
              } @else {
                {{ 'answer.decision.already.body' | transloco }}
              }
            </p>
            <div class="answer__banner-actions">
              <button tc-button size="sm" type="button" (click)="refreshRequested.emit()">
                {{ 'answer.error.refresh' | transloco }}
              </button>
              @if (banner.url; as url) {
                <a class="answer__banner-link" [href]="url" target="_blank" rel="noopener noreferrer"
                  >{{ 'answer.receipt.open' | transloco
                  }}<span class="tc-sr-only"> {{ 'push.arrive.external' | transloco }}</span
                  ><tc-icon name="external" size="sm"
                /></a>
              }
            </div>
          }
        </section>
      }
      @if (!isAlreadyAnswered()) {
        <tc-option-answer
          [questions]="option.questions"
          [idPrefix]="idPrefix()"
          [busy]="isBusy()"
          [(overrides)]="overrides"
          [(comment)]="comment"
        />
      }
    }
    @if (!actionsOutside()) {
      <ng-container [ngTemplateOutlet]="actionsTemplate" />
    }
    <ng-template #actionsTemplate>
      @if (!isAlreadyAnswered()) {
        <div #actionsGroup class="answer__actions" role="group" [attr.aria-label]="item().title">
          @if (option() !== null) {
            <button
              tc-button
              type="button"
              variant="primary"
              data-command="approve"
              [loading]="pending() === 'approve'"
              [attr.aria-disabled]="isBusy() ? 'true' : null"
              (click)="answer('approve')"
            >
              {{ primaryLabelKey() | transloco }}
            </button>
            @if (item().allowedCommands.includes('reject')) {
              <button
                tc-button
                type="button"
                variant="secondary"
                data-command="reject"
                [loading]="pending() === 'reject'"
                [attr.aria-disabled]="isBusy() ? 'true' : null"
                (click)="answer('reject')"
              >
                {{ 'answer.command.reject' | transloco }}
              </button>
            }
          } @else {
            @for (command of item().allowedCommands; track command) {
              <button
                tc-button
                type="button"
                [variant]="variants[command]"
                [loading]="pending() === command"
                [attr.aria-disabled]="isBusy() ? 'true' : null"
                [attr.data-command]="command"
                (click)="answer(command)"
              >
                {{ 'answer.command.' + command | transloco }}
              </button>
            }
          }
        </div>
      }
    </ng-template>
    <p class="tc-sr-only" aria-live="polite">
      @if (pending() !== null) {
        {{ 'answer.busy' | transloco: { n: item().number } }}
      }
    </p>
    @if (failure(); as failure) {
      @if (failure.kind === 'not-connected') {
        <div class="answer__connect" data-testid="answer-connect" role="status">
          <p class="answer__connect-title">{{ 'answer.error.not-connected' | transloco }}</p>
          <p class="answer__connect-hint">{{ 'answer.error.not-connectedHint' | transloco }}</p>
          <a tc-button variant="primary" routerLink="/settings">{{
            'answer.error.connectAction' | transloco
          }}</a>
        </div>
      } @else {
        <tc-state-block
          kind="error"
          data-testid="answer-error"
          [attr.data-kind]="failure.kind"
          [title]="'answer.error.' + failure.kind | transloco"
          [description]="'answer.error.' + failure.kind + 'Hint' | transloco"
        >
          @switch (failure.recovery) {
            @case ('retry') {
              <button tc-button tc-state-action type="button" (click)="retry()">
                {{ 'answer.error.retry' | transloco }}
              </button>
            }
            @case ('refresh') {
              <button tc-button tc-state-action type="button" (click)="refreshRequested.emit()">
                {{ 'answer.error.refresh' | transloco }}
              </button>
            }
            @case ('settings') {
              <a tc-button tc-state-action routerLink="/settings">{{ 'shell.settings' | transloco }}</a>
            }
            @case ('project-setup') {
              <tc-project-setup-link tc-state-action [slug]="item().project.slug" />
            }
          }
        </tc-state-block>
      }
    }
  `,
  styleUrl: './answer-question.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-answer-question' },
})
export class AnswerQuestion {
  private readonly client = inject(AnswerClient);
  private readonly sheet = inject(Sheet);
  private readonly transloco = inject(TranslocoService);
  private readonly answeredItems = inject(AnsweredItems);
  private readonly counts = inject(NeedsYouCounts);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly item = input.required<QuestionItem>();
  /** The answer is recorded on GitHub (new or replayed). */
  readonly answered = output<AnswerGiven>();
  /** The item changed on GitHub (closed, no longer waiting): the list should be read again. */
  readonly refreshRequested = output<void>();
  /**
   * The actions outlet (#1323 slice 3b): the host pins the answer row elsewhere (the queue's footer) by rendering
   * `actions` itself, and the card leaves it out. Off: the row stays under the card's questions.
   */
  readonly actionsOutside = input(false, { transform: booleanAttribute });
  /** The answer row, for a host that pins it (`actionsOutside`); empty while the item is answered elsewhere. */
  readonly actions = viewChild<TemplateRef<unknown>>('actionsTemplate');
  private readonly actionsGroup = viewChild<ElementRef<HTMLElement>>('actionsGroup');

  protected readonly variants = VARIANTS;
  /** The command being written; set before any dialog opens, so a second tap is ignored. */
  protected readonly pending = signal<AnswerCommand | null>(null);
  private readonly asking = signal(false);
  /** Recorded: the card stamps and folds away; nothing on it takes another answer meanwhile. */
  private readonly recorded = signal(false);
  /** Writing, asking or recorded: the card takes nothing new (#1323: the push arrival checks it too). */
  readonly isBusy = computed(() => this.pending() !== null || this.asking() || this.recorded());
  protected readonly failure = signal<AnswerFailure | null>(null);
  private lastSent: SentAnswer | null = null;

  /** #1323: the option card this item is, or `null` for every other answer. */
  protected readonly option = computed(
    (): OptionCard | null => {
      const item = this.item();
      const revision = item.ownerQuestionsRevision;
      const questions = item.ownerQuestions;
      return isOptionCard(item) &&
        typeof revision === 'string' &&
        questions !== null &&
        questions !== undefined
        ? { questions, revision }
        : null;
    },
    { equal: (a, b) => a === b || (a !== null && b !== null && a.revision === b.revision) },
  );
  /** The owner's picks that differ from the recommendation; empty: «Как рекомендовано». */
  protected readonly overrides = signal<Overrides>({});
  protected readonly comment = signal('');
  protected readonly banner = signal<DecisionBanner | null>(null);
  protected readonly isAlreadyAnswered = computed(() => this.banner()?.kind === 'already');
  /** #1323 slice 3: a changed choice or a typed comment not sent yet; the queue asks before it leaves them. */
  readonly hasUnsent = computed(
    () => !this.recorded() && (Object.keys(this.overrides()).length > 0 || this.comment().trim() !== ''),
  );
  protected readonly primaryLabelKey = computed(() => {
    const option = this.option();
    return option !== null && changesOf(option.questions, this.overrides()).length > 0
      ? 'answer.decision.answerSo'
      : 'answer.decision.asRecommended';
  });
  protected readonly idPrefix = computed(() => `${this.item().project.slug}-${this.item().number}`);
  protected readonly bannerId = `tc-decision-banner-${nextAnswerId++}`;
  /** The revision the card last showed; `undefined` before the first. */
  private shownRevision: string | null | undefined = undefined;

  constructor() {
    // #1323, UX spec §6.1: new questions reset the choice to the new recommendations. Never silently under a choice or
    // a comment the owner made: the card says «Вопрос изменился» (the comment is kept).
    effect(() => {
      const revision = this.option()?.revision ?? null;
      untracked(() => this.onRevision(revision));
    });
  }

  async answer(command: AnswerCommand): Promise<void> {
    if (this.isBusy() || !this.item().allowedCommands.includes(command)) {
      return;
    }
    const option = this.option();
    if (option !== null && command === 'approve') {
      await this.approveOptions(option);
      return;
    }
    this.asking.set(true);
    let request: AnswerRequest | null;
    try {
      request = await this.prepare(command);
    } finally {
      this.asking.set(false);
    }
    if (request === null) {
      return;
    }
    await this.send(request);
  }

  /**
   * #1323 slice 4: whether the push button «Как рекомендовано» can open its confirmation here — an option card that
   * still takes «Как рекомендовано», with nothing in flight and no safety banner up.
   */
  canConfirmRecommended(): boolean {
    return (
      this.option() !== null &&
      !this.isBusy() &&
      this.banner() === null &&
      this.item().allowedCommands.includes('approve')
    );
  }

  /**
   * #1323 slice 4: the push button «Как рекомендовано» led here. The choices go back to the recommendations and the
   * confirmation opens — the category's sheet for money, legal, access or release, «Ответить как рекомендовано?»
   * otherwise. Only its «Подтвердить» writes, `via: 'push'`; «Вернуться к вопросу» leaves the card as it is.
   */
  async confirmRecommended(): Promise<void> {
    const option = this.option();
    if (option === null || !this.canConfirmRecommended()) {
      return;
    }
    this.overrides.set({});
    const comment = this.comment().trim();
    const ownerSaid = comment === '' ? this.transloco.translate('answer.decision.asRecommended') : comment;
    const request = answerRequestOf(
      'approve',
      ownerSaid,
      '',
      { revision: option.revision, choices: decisionChoicesOf(option.questions, {}), confirmed: true },
      'push',
    );
    await this.confirmAndSend(sensitiveCategoriesOf(categoriesOfItem(this.item())), option, request);
  }

  /**
   * #1323 slice 4: the item changed between the push and the re-read: «Вопрос изменился» over the current questions,
   * the choices reset to their recommendations, and no confirmation.
   */
  showQuestionChanged(): void {
    this.overrides.set({});
    this.lastSent = null;
    this.showBanner({ kind: 'changed' });
  }

  /** Repeats the last request unchanged, so a comment that did get written is replayed, not posted again. */
  async retry(): Promise<void> {
    if (this.lastSent !== null && !this.isBusy()) {
      await this.repeat(this.lastSent);
    }
  }

  private onRevision(revision: string | null): void {
    const shown = this.shownRevision;
    this.shownRevision = revision;
    if (shown === undefined || shown === revision) {
      return;
    }
    const isDirty = Object.keys(this.overrides()).length > 0 || this.comment().trim() !== '';
    this.overrides.set({});
    this.lastSent = null;
    if (this.banner()?.kind === 'already') {
      this.banner.set(null);
    }
    if (isDirty && shown !== null && revision !== null) {
      this.showBanner({ kind: 'changed' });
    }
  }

  /** A new request, or the last one again when the owner tapped the same answer after a failure. */
  private async send(request: AnswerRequest): Promise<void> {
    const last = this.lastSent;
    if (last !== null && isSameRequest(last, request, this.item().askId ?? null)) {
      // The same answer tapped again after a failure: a repeat, like Retry.
      await this.repeat(last);
      return;
    }
    await this.submit(request);
  }

  /**
   * #1323: «Как рекомендовано» / «Ответить так» on an option card. Every question's choice and the revision go with it;
   * the owner's comment (or the button's words) is what they said. A money, legal, access or release item is written
   * only from the confirmation sheet; any other at once.
   */
  private async approveOptions(option: OptionCard): Promise<void> {
    const comment = this.comment().trim();
    const ownerSaid = comment === '' ? this.transloco.translate(this.primaryLabelKey()) : comment;
    const requestOf = (confirmed: boolean): AnswerRequest =>
      answerRequestOf('approve', ownerSaid, '', {
        revision: option.revision,
        choices: decisionChoicesOf(option.questions, this.overrides()),
        confirmed,
      });
    const sensitive = sensitiveCategoriesOf(categoriesOfItem(this.item()));
    if (sensitive.length === 0) {
      await this.send(requestOf(false));
      return;
    }
    await this.confirmAndSend(sensitive, option, requestOf(true));
  }

  /**
   * The category confirmation (UX spec §3): the sheet writes from «Подтвердить» and stays open, loading, until the
   * answer is recorded or fails; cancelling writes nothing and leaves the choices and the comment as they were.
   */
  private async confirmAndSend(
    categories: readonly OwnerCategory[],
    option: OptionCard,
    request: AnswerRequest,
  ): Promise<void> {
    const context = this.item().authorTrusted ? this.item().context : null;
    const data: DecisionConfirmData = {
      categories,
      questions: option.questions,
      overrides: this.overrides(),
      comment: this.comment().trim(),
      ifApproved: context?.ifApproved ?? null,
      costAndRisk: context?.costAndRisk ?? null,
      send: () => this.send(request),
    };
    this.asking.set(true);
    try {
      const ref = this.sheet.open<boolean, DecisionConfirmData>(DecisionConfirmSheet, {
        title: this.transloco.translate(decisionConfirmTitleKey(categories)),
        role: 'alertdialog',
        ...(categories.length > 0 ? { describedBy: DECISION_CONFIRM_EFFECT_ID } : {}),
        data,
      });
      await firstValueFrom(ref.closed);
    } finally {
      this.asking.set(false);
    }
  }

  /**
   * Within the replay window of the first attempt the endpoint answers a written comment from its record, so the
   * same request goes again. Past it, the item is re-read first (#120): a repeat would post a second comment. The
   * window counts from the first attempt, not the last: the comment may have been written then, and the endpoint's
   * replay counts from the write, so Retries spaced under the window apart still re-read once the first is past it.
   */
  private async repeat(last: SentAnswer): Promise<void> {
    const now = Date.now();
    // A decision is idempotent by its key for a day: no lookup, the same request again.
    if (this.isTracker() || now - last.firstSentAt <= ANSWER_REPLAY_WINDOW_MS) {
      await this.submit(last.request);
      return;
    }
    const item = this.item();
    this.pending.set(last.request.command);
    this.keepFocusOnRetry(last.request.command);
    this.failure.set(null);
    const found = await this.client.lookup(
      item.project.slug,
      item.number,
      last.request,
      now - last.firstSentAt,
    );
    if (!found.ok) {
      this.pending.set(null);
      await this.onFailure(found.failure, last);
      return;
    }
    if (found.answer !== null) {
      // The server returns a write only when it is this very request (`AnswerLookupResponse`: on an option card, the
      // same bytes with the write's own date); another answer comes back as `already-answered`, the banner.
      this.pending.set(null);
      this.recordAnswer(item, found.answer, last.request);
      return;
    }
    await this.submit(last.request);
  }

  /** The confirmations and the reason the answer needs; `null` when the owner backs out. */
  private async prepare(command: AnswerCommand): Promise<AnswerRequest | null> {
    const t = (key: string): string => this.transloco.translate(key);
    if (!this.item().authorTrusted) {
      const item = this.item();
      const isSure = await this.sheet.confirm({
        title: t('answer.confirm.untrustedTitle'),
        message: t('answer.confirm.untrustedMessage'),
        confirmLabel: t('answer.confirm.untrustedOk'),
        tone: 'danger',
        // #370: the warning says to read the item on GitHub first; without a GitHub url (never seen today, since
        // an untrusted item is always a GitHub issue) the dialog still works, just without the link.
        ...(item.url === null
          ? {}
          : {
              link: {
                label: this.transloco.translate('answer.confirm.untrustedLink', { n: item.number }),
                href: item.url,
              },
            }),
      });
      if (!isSure) {
        return null;
      }
    }
    const ownerSaid = t(`answer.command.${command}`);
    if (isReasonCommand(command)) {
      const ref = this.sheet.open<string, ReasonSheetData>(ReasonSheet, {
        title: t(`answer.reason.title.${command}`),
        data: { command },
        autoFocus: 'textarea',
      });
      const reason = await firstValueFrom(ref.closed);
      if (typeof reason !== 'string' || reason.trim() === '') {
        return null;
      }
      const option = this.option();
      // #1323: a reject on an option card binds to the revision too, so it never lands on questions the owner did not
      // read. The written reason is the deliberate step a sensitive reject needs; it chooses and spends nothing.
      return option === null
        ? answerRequestOf(command, ownerSaid, reason)
        : answerRequestOf(command, ownerSaid, reason, {
            revision: option.revision,
            confirmed: sensitiveCategoriesOf(categoriesOfItem(this.item())).length > 0,
          });
    }
    if (command === 'go') {
      const isSure = await this.sheet.confirm({
        title: t('answer.confirm.goTitle'),
        message: t('answer.confirm.goMessage'),
        confirmLabel: ownerSaid,
      });
      if (!isSure) {
        return null;
      }
    }
    return answerRequestOf(command, ownerSaid);
  }

  /** Retry lives in the error block, which goes away now: focus moves to the answer being repeated, not to the page. */
  private keepFocusOnRetry(command: AnswerCommand): void {
    const root = this.host.nativeElement;
    const focused = root.ownerDocument.activeElement;
    if (focused !== null && root.querySelector('[data-testid="answer-error"]')?.contains(focused)) {
      const actions = this.actionsGroup()?.nativeElement ?? root;
      actions.querySelector<HTMLElement>(`[data-command="${command}"]`)?.focus();
    }
  }

  private async submit(request: AnswerRequest): Promise<void> {
    const item = this.item();
    const last = this.lastSent;
    const sent: SentAnswer =
      last !== null && last.request === request
        ? last
        : {
            request,
            firstSentAt: Date.now(),
            idempotencyKey: crypto.randomUUID(),
            askId: item.askId ?? null,
          };
    this.lastSent = sent;
    this.pending.set(request.command);
    this.keepFocusOnRetry(request.command);
    this.failure.set(null);
    this.banner.set(null);
    const send = (): Promise<AnswerResult> =>
      this.isTracker()
        ? this.client.decide(
            {
              slug: item.project.slug,
              number: item.number,
              section: item.section,
              askId: sent.askId,
            },
            request,
            sent.idempotencyKey,
          )
        : this.client.submit(item.project.slug, item.number, request);
    let result = await send();
    if (!result.ok && result.failure.kind === 'in-progress') {
      // The same answer is being written by an earlier tap: wait for it, then the repeat is answered as a replay.
      const wait = Math.min(result.failure.retryAfter ?? 2, IN_PROGRESS_MAX_WAIT_S);
      await new Promise<void>((resolve) => setTimeout(resolve, wait * 1000));
      result = await send();
    }
    this.pending.set(null);
    if (!result.ok) {
      await this.onFailure(result.failure, sent);
      return;
    }
    this.recordAnswer(item, result.response, request);
  }

  /**
   * Why the answer was not recorded, shown on the card. An option card's refusals (#1323, UX spec §6.1) are not the
   * error block: changed questions re-read the item under «Вопрос изменился»; an answer already recorded for this
   * revision is «На этот вопрос уже ответили» — unless this request went out before, when it is this very answer's
   * record; a missing confirmation is asked for.
   */
  private async onFailure(failure: AnswerFailure, sent: SentAnswer): Promise<void> {
    const refusal: DecisionRefusal = failure.refusal ?? { decidedAt: null, url: null, categories: [] };
    switch (failure.kind) {
      case 'question-changed':
        this.lastSent = null;
        this.overrides.set({});
        this.showBanner({ kind: 'changed' });
        this.refreshRequested.emit();
        return;
      case 'already-answered':
        // Always the banner, a repeat included (UX §6.1): a 409 never proves the recorded answer is this request's,
        // and claiming it would show the owner choices the record does not hold. The server replays our own answer
        // (the same bytes, or the same Idempotency-Key on the tracker) as a success instead.
        this.lastSent = null;
        this.showBanner({ kind: 'already', at: refusal.decidedAt, url: refusal.url });
        return;
      case 'confirmation-required': {
        const decision = sent.request.decision;
        const option = this.option();
        const categories = sensitiveCategoriesOf(
          refusal.categories.length > 0 ? refusal.categories : categoriesOfItem(this.item()),
        );
        // The server wants a confirmation the card did not know of (the labels changed since the read): ask now.
        if (decision !== undefined && !decision.confirmed && option !== null && categories.length > 0) {
          this.lastSent = null;
          await this.confirmAndSend(categories, option, {
            ...sent.request,
            decision: { ...decision, confirmed: true },
          });
          return;
        }
        this.failure.set({ kind: 'unknown', recovery: 'retry', retryAfter: null });
        return;
      }
      default:
        this.failure.set(failure);
    }
  }

  private showBanner(banner: DecisionBanner): void {
    this.banner.set(banner);
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>(`#${CSS.escape(this.bannerId)}`)?.focus(),
      { injector: this.injector },
    );
  }

  /** A console-tracker item (#435): answered with an owner decision, not a GitHub comment. */
  private isTracker(): boolean {
    const key = this.item().key;
    return key !== undefined && key !== null;
  }

  private recordAnswer(item: QuestionItem, response: AnswerResponse, request: AnswerRequest): void {
    // Recorded: nothing is left to repeat, so a later tap is a new answer with a new key (#457).
    this.lastSent = null;
    const changes = changesOfRequest(item, request);
    // An option card keeps its controls under the stamp (#1323); they take no second answer meanwhile.
    this.recorded.set(changes !== null);
    this.answeredItems.record({
      slug: item.project.slug,
      number: item.number,
      command: response.command,
      url: response.url,
      answeredAt: new Date().toISOString(),
      ...(changes === null ? {} : { decided: { changes } }),
    });
    void this.counts.refresh();
    this.answered.emit({ item, response, changes });
  }
}

/** The questions an option card's approve answered otherwise than recommended; `null` for any other answer. */
function changesOfRequest(item: QuestionItem, request: AnswerRequest): readonly AnsweredChange[] | null {
  const choices = request.decision?.choices;
  const questions = item.ownerQuestions;
  if (
    request.command !== 'approve' ||
    choices === undefined ||
    questions === null ||
    questions === undefined
  ) {
    return null;
  }
  const overrides: Record<number, string> = {};
  for (const choice of choices) {
    overrides[choice.number] = choice.letter;
  }
  return changesOf(questions, overrides).map((change) => ({ number: change.number, letter: change.chosen }));
}
