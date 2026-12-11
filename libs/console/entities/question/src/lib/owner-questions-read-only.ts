import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, type TemplateRef } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Chip } from '@console/shared/ui';

export interface ReadOnlyOption {
  readonly letter: string;
  readonly text: string;
  readonly recommended: boolean;
  /** The owner's pick, once decided (the decision log); a waiting card has none. */
  readonly chosen?: boolean;
}

export interface ReadOnlyQuestion {
  readonly number: number;
  readonly text: string;
  readonly options: readonly ReadOnlyOption[];
}

/** How a text is drawn: by default plain interpolation; the decision log passes one that marks search hits. */
export interface ReadOnlyTextContext {
  readonly $implicit: string;
}

/**
 * The owner questions of an option card drawn read-only (#1323 §6.5, reused by the decision log #1327): numbered
 * questions, lettered options, the team's option with «Рекомендуем» and the owner's with «Выбрано». Two separate word
 * marks, never merged, never colour alone. Sibling blocks, never an `<ol>`: the number is read once, from the line.
 */
@Component({
  selector: 'tc-owner-questions-read-only',
  imports: [Chip, NgTemplateOutlet, TranslocoPipe],
  template: `
    <div class="question__owner-questions" data-testid="owner-questions">
      @for (question of questions(); track question.number) {
        <div class="question__owner-question">
          <p class="question__owner-question-text">
            <span class="question__owner-question-number">{{
              'questions.ownerQuestions.number' | transloco: { n: question.number }
            }}</span>
            <span dir="auto"
              ><ng-container
                *ngTemplateOutlet="textTemplate() ?? plain; context: { $implicit: question.text }"
            /></span>
          </p>
          <div class="question__options">
            @for (option of question.options; track option.letter) {
              <p
                class="question__option"
                [class.question__option--recommended]="option.recommended"
                [class.question__option--chosen]="option.chosen === true"
                [attr.data-recommended]="option.recommended ? '' : null"
                [attr.data-chosen]="option.chosen === true ? '' : null"
              >
                <span class="question__option-letter">({{ option.letter }})</span>
                <span dir="auto"
                  ><ng-container
                    *ngTemplateOutlet="textTemplate() ?? plain; context: { $implicit: option.text }"
                /></span>
                @if (option.recommended) {
                  <tc-chip tone="accent">{{ 'questions.ownerQuestions.recommended' | transloco }}</tc-chip>
                }
                @if (option.chosen === true) {
                  <tc-chip tone="success">{{ 'questions.ownerQuestions.chosen' | transloco }}</tc-chip>
                }
              </p>
            }
          </div>
        </div>
      }
    </div>
    <ng-template #plain let-text>{{ text }}</ng-template>
  `,
  styleUrl: './owner-questions-read-only.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OwnerQuestionsReadOnly {
  readonly questions = input.required<readonly ReadOnlyQuestion[]>();
  readonly textTemplate = input<TemplateRef<ReadOnlyTextContext> | null>(null);
}
