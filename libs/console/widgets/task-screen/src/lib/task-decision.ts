import {
  afterNextRender,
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
  untracked,
} from '@angular/core';
import type { QuestionItem } from '@console/entities/question';
import { QuestionCard, QuestionsApi } from '@console/entities/question';
import { AnswerQuestion, type AnswerGiven } from '@console/features/answer-question';
import { LocalTimePipe, TranslocoPipe } from '@console/shared/i18n';
import { Receipt } from '@console/shared/ui';
import {
  ANSWERS,
  categoriesOf,
  isTeamRecommendation,
  isTrustedCreator,
  itemSectionOf,
  ownerQuestionsOf,
} from '@shared/owner-grammar';
import type { AnswerCommand, AskDto, ItemDto } from '@shared/contracts';

const NEGATIVE: ReadonlySet<AnswerCommand> = new Set(['reject', 'no-go']);

/**
 * The item as a decision card (#16's, on the task screen): what it waits for from the open console ask, else the
 * section's own answers; `null` when the item waits for nothing. An imported item stays untrusted (R7).
 */
export function decisionItemOf(
  project: { readonly slug: string; readonly name: string },
  item: ItemDto,
  asks: readonly AskDto[],
): QuestionItem | null {
  if (item.state === 'closed') {
    return null;
  }
  const authorTrusted = isTrustedCreator(item.createdBy.kind);
  // The server's rule (#1321): a team item that asks owner questions is a question, answered approve or reject.
  const section = itemSectionOf(item.labels, item.kind, item.body, authorTrusted);
  if (section === null) {
    return null;
  }
  const open = asks.find((ask) => ask.state === 'open' && ask.source === 'console') ?? null;
  const grammar = ANSWERS[section];
  return {
    project,
    section,
    number: item.number,
    key: item.key,
    askId: open?.id ?? null,
    title: item.title,
    url: null,
    ask: open?.ask ?? null,
    body: item.body,
    authorTrusted,
    allowedCommands: (open?.commands ?? grammar).filter((command) => grammar.includes(command)),
    category: open?.category ?? null,
    // #1323: the open console ask's category first, then the item's `owner:*` labels, as the decisions route reads them.
    categories: categoriesOf(open === null ? item.labels : [`owner:${open.category}`, ...item.labels]),
    recommendation: isTeamRecommendation(open?.recommended) ? open.recommended : null,
    // A console ask is the job's plain question, not a GitHub answer line: the card shows it as the question.
    context:
      open === null
        ? null
        : {
            summary: null,
            question: open.ask,
            why: null,
            ifApproved: null,
            ifRejected: null,
            costAndRisk: null,
            structured: false,
          },
  };
}

/**
 * "Waits for your decision" on the task screen (#409 §3): Approve / Reject by button only — #16's card and reason
 * sheet, posting an owner decision that names the open ask (#443) with its own idempotency key. Once recorded, the
 * receipt takes focus: "Approved · TC-345 · 14:05 · the team reads it on its next run".
 */
@Component({
  selector: 'tc-task-decision',
  imports: [AnswerQuestion, LocalTimePipe, QuestionCard, Receipt, TranslocoPipe],
  template: `
    @if (given(); as given) {
      <tc-receipt [tone]="isNegative() ? 'negative' : 'positive'" data-testid="task-decision-receipt">
        <span tc-receipt-verb>
          <span class="tc-task-decision__verb" tabindex="-1">{{
            (given.changes === null ? 'answer.receipt.status.' + given.response.command : 'answer.receipt.status.decided')
              | transloco
          }}</span>
        </span>
        <span tc-receipt-detail dir="auto"
          >{{ item().title }}@if (given.changes; as changes) {
            —
            @if (changes.length === 0) {
              {{ 'answer.decision.receipt.recommended' | transloco }}
            } @else if (changes.length === 1) {
              {{
                'answer.decision.receipt.changedOne' | transloco: { n: changes[0].number, letter: changes[0].letter }
              }}
            } @else {
              {{ 'answer.decision.receipt.changedMany' | transloco: { n: changes.length } }}
            }
          }</span
        >
        <span tc-receipt-meta>{{
          'item.decisionMeta' | transloco: { key: item().key, time: (givenAt() | localTime) }
        }}</span>
      </tc-receipt>
    } @else if (question(); as question) {
      <tc-question-card
        [item]="question"
        [showTaskLink]="false"
        [heading]="'item.decisionHeading' | transloco"
        data-testid="task-decision"
      >
        <tc-answer-question
          tc-question-actions
          [item]="question"
          (answered)="onAnswered($event)"
          (refreshRequested)="refreshRequested.emit()"
        />
      </tc-question-card>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-task-decision' },
  // Nothing waits: no empty row in the screen's grid.
  styles: ':host { display: block; } :host(:empty) { display: none; }',
})
export class TaskDecision {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly slug = input.required<string>();
  readonly projectName = input.required<string>();
  readonly item = input.required<ItemDto>();
  readonly asks = input.required<readonly AskDto[]>();
  /** Recorded: the screen reads the task again (its status and History moved). */
  readonly decided = output<void>();
  readonly refreshRequested = output<void>();

  private readonly questionsApi = inject(QuestionsApi);

  protected readonly given = signal<AnswerGiven | null>(null);
  protected readonly givenAt = signal<string>('');
  /**
   * #1323: the same item as the project's questions read it, for its option card — the questions as the card shows
   * them and the revision an answer binds to are the server's (`ownerQuestionsDtoOf`), never re-derived here.
   */
  private readonly listed = signal<QuestionItem | null>(null);
  private readonly local = computed(() =>
    decisionItemOf({ slug: this.slug(), name: this.projectName() }, this.item(), this.asks()),
  );
  protected readonly question = computed((): QuestionItem | null => {
    const local = this.local();
    const listed = this.listed();
    if (local === null || listed === null || listed.number !== local.number) {
      return local;
    }
    return {
      ...local,
      ownerQuestions: listed.ownerQuestions ?? null,
      ownerQuestionsRevision: listed.ownerQuestionsRevision ?? null,
      categories: listed.categories ?? local.categories ?? [],
    };
  });

  /** The item to read the option card of: only a team question whose body asks owner questions, once per body. */
  private readonly optionSource = computed(
    () => {
      const local = this.local();
      const body = local?.body ?? null;
      return local !== null &&
        local.section === 'question' &&
        local.authorTrusted &&
        body !== null &&
        ownerQuestionsOf(body).kind === 'questions'
        ? local
        : null;
    },
    { equal: (a, b) => a === b || (a !== null && b !== null && a.number === b.number && a.body === b.body) },
  );

  constructor() {
    effect(() => {
      const source = this.optionSource();
      untracked(() => void this.readListed(source));
    });
  }

  private readToken = 0;

  private async readListed(local: QuestionItem | null): Promise<void> {
    const token = ++this.readToken;
    if (local === null) {
      this.listed.set(null);
      return;
    }
    try {
      const items = await this.questionsApi.projectQuestions(local.project);
      if (token === this.readToken) {
        this.listed.set(items.find((item) => item.number === local.number) ?? null);
      }
    } catch {
      // Without the read the card stays the plain approve/reject one; the server refuses nothing it would not anyway.
      if (token === this.readToken) {
        this.listed.set(null);
      }
    }
  }
  protected readonly isNegative = computed(() => {
    const given = this.given();
    return given !== null && NEGATIVE.has(given.response.command);
  });

  protected onAnswered(given: AnswerGiven): void {
    this.given.set(given);
    this.givenAt.set(new Date().toISOString());
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>('.tc-task-decision__verb')?.focus(),
      {
        injector: this.injector,
      },
    );
    this.decided.emit();
  }
}
