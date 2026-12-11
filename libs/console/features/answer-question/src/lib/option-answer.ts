import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  model,
} from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Callout, Chip, Choice, ChoiceGroup, Field, FieldControl, Icon } from '@console/shared/ui';
import type { OwnerQuestionDto } from '@shared/contracts';
import { changesOf, chosenOf, recommendedOf, withChoice, type Overrides } from './option-choices';

/** The owner's comment next to their choice (UX spec §2.2): what the team reads with it. */
export const OPTION_COMMENT_MAX_LENGTH = 500;
/** The counter shows from here on, so it only appears when the limit is near. */
const COMMENT_COUNTER_FROM = 400;

/**
 * The questions of an option card (#1323, UX spec §2): one `fieldset` per question with its legend «Вопрос 1. …»
 * (never an `<ol>`, so the number is read once), one native radio per option with the recommended one preselected
 * and marked «Рекомендуем» inside its label, the «Изменено» line with «Вернуть (a)» under a changed question, the
 * change summary, and the optional comment. Presentational: the answer row and the writes are `AnswerQuestion`'s.
 * Every text is untrusted and only interpolated.
 */
@Component({
  selector: 'tc-option-answer',
  imports: [Button, Callout, Chip, Choice, ChoiceGroup, Field, FieldControl, Icon, TranslocoPipe],
  template: `
    <div class="options__questions" data-testid="option-questions">
      @for (question of questions(); track question.number) {
        <div class="options__question">
          <fieldset
            tc-choice-group
            [legend]="
              ('questions.ownerQuestions.number' | transloco: { n: question.number }) + ' ' + question.text
            "
            [attr.data-question]="question.number"
            [attr.aria-describedby]="isChanged(question) ? changedId(question) : null"
          >
            @for (option of question.options; track option.letter) {
              <label tc-choice [off]="busy()">
                <input
                  type="radio"
                  [name]="nameOf(question)"
                  [value]="option.letter"
                  [checked]="chosen(question) === option.letter"
                  [attr.data-letter]="option.letter"
                  (change)="choose(question, option.letter)"
                />
                <span class="options__option">
                  <span class="options__letter">({{ option.letter }})</span>
                  <span dir="auto">{{ option.text }}</span>
                  @if (option.recommended) {
                    <tc-chip tone="accent" class="options__recommended">{{
                      'questions.ownerQuestions.recommended' | transloco
                    }}</tc-chip>
                  }
                </span>
              </label>
            }
          </fieldset>
          @if (isChanged(question)) {
            <p class="options__changed" data-testid="option-changed" [id]="changedId(question)">
              <tc-icon name="pencil" size="sm" />
              <span>{{
                'questions.ownerQuestions.changed' | transloco: { letter: recommendedOf(question) }
              }}</span>
              <button
                tc-button
                variant="quiet"
                size="sm"
                type="button"
                class="options__restore"
                data-testid="option-restore"
                [attr.aria-disabled]="busy() ? 'true' : null"
                (click)="restore(question)"
              >
                {{ 'questions.ownerQuestions.restore' | transloco: { letter: recommendedOf(question) } }}
              </button>
            </p>
          }
        </div>
      }
    </div>
    @if (changes().length > 0) {
      <section tc-callout tone="warning" class="options__summary" data-testid="option-summary">
        <p class="options__summary-title">{{ 'questions.ownerQuestions.summaryTitle' | transloco }}</p>
        <ul class="options__summary-list">
          @for (change of changes(); track change.number) {
            <li>
              {{
                'questions.ownerQuestions.summaryLine'
                  | transloco: { n: change.number, chosen: change.chosen, recommended: change.recommended }
              }}
            </li>
          }
        </ul>
      </section>
    }
    <tc-field
      class="options__comment"
      [label]="'questions.ownerQuestions.comment' | transloco"
      [hint]="'questions.ownerQuestions.commentHint' | transloco"
      [note]="
        commentLeft() === null
          ? ''
          : ('questions.ownerQuestions.commentLeft' | transloco: { n: commentLeft() })
      "
    >
      <textarea
        tcInput
        rows="2"
        data-testid="option-comment"
        [maxLength]="commentMax"
        [value]="comment()"
        [attr.aria-disabled]="busy() ? 'true' : null"
        [readOnly]="busy()"
        (input)="onComment($event)"
      ></textarea>
    </tc-field>
  `,
  styleUrl: './option-answer.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-option-answer' },
})
export class OptionAnswer {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly questions = input.required<readonly OwnerQuestionDto[]>();
  /** Unique per item on the page (`<slug>-<number>`): radios share a name per item and question. */
  readonly idPrefix = input.required<string>();
  readonly overrides = model<Overrides>({});
  readonly comment = model('');
  /** While an answer is being written every control is `aria-disabled` and nothing changes. */
  readonly busy = input(false, { transform: booleanAttribute });

  protected readonly commentMax = OPTION_COMMENT_MAX_LENGTH;
  protected readonly recommendedOf = recommendedOf;
  protected readonly changes = computed(() => changesOf(this.questions(), this.overrides()));
  protected readonly commentLeft = computed(() => {
    const length = this.comment().length;
    return length >= COMMENT_COUNTER_FROM ? OPTION_COMMENT_MAX_LENGTH - length : null;
  });

  private readonly legendPrefix = computed(() => `q-${this.idPrefix()}`);

  protected nameOf(question: OwnerQuestionDto): string {
    return `${this.legendPrefix()}-${question.number}`;
  }

  protected changedId(question: OwnerQuestionDto): string {
    return `${this.nameOf(question)}-changed`;
  }

  protected chosen(question: OwnerQuestionDto): string {
    return chosenOf(question, this.overrides());
  }

  protected isChanged(question: OwnerQuestionDto): boolean {
    return this.chosen(question) !== recommendedOf(question);
  }

  protected choose(question: OwnerQuestionDto, letter: string): void {
    if (this.busy()) {
      return;
    }
    this.overrides.update((overrides) => withChoice(question, overrides, letter));
  }

  /** «Вернуть (a)»: the recommendation again, and focus on its radio (the button itself goes away). */
  protected restore(question: OwnerQuestionDto): void {
    if (this.busy()) {
      return;
    }
    const letter = recommendedOf(question);
    this.overrides.update((overrides) => withChoice(question, overrides, letter));
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLInputElement>(
            `input[name="${CSS.escape(this.nameOf(question))}"][value="${CSS.escape(letter)}"]`,
          )
          ?.focus(),
      { injector: this.injector },
    );
  }

  protected onComment(event: Event): void {
    if (event.target instanceof HTMLTextAreaElement && !this.busy()) {
      this.comment.set(event.target.value);
    }
  }
}
