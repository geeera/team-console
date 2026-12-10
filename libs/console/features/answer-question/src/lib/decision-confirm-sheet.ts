import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, Callout, DIALOG_DATA, DialogRef, SheetFooter } from '@console/shared/ui';
import type { OwnerCategory, OwnerQuestionDto } from '@shared/contracts';
import { chosenOf, recommendedOf, type Overrides } from './option-choices';

/** The id of the effect lines inside the sheet: the dialog's `aria-describedby`. */
export const DECISION_CONFIRM_EFFECT_ID = 'tc-decision-confirm-effect';

export interface DecisionConfirmData {
  /** The sensitive categories in `OWNER_CATEGORIES` order; empty only from the push action on another item (slice 4). */
  readonly categories: readonly OwnerCategory[];
  readonly questions: readonly OwnerQuestionDto[];
  readonly overrides: Overrides;
  /** The owner's comment, trimmed; `''` when they wrote none. */
  readonly comment: string;
  /** «Если одобрите»: the team's outcome, `null` when it wrote none. */
  readonly ifApproved: string | null;
  /** «Цена и риск» for a money decision; `null`: the team gave none («Цена не указана — спросите PM»). */
  readonly costAndRisk: string | null;
  /**
   * Writes the answer; the sheet stays open with «Подтвердить» loading until it settles, then closes either way (a
   * failure is the card's to show). Must never reject: `AnswerClient` maps every HTTP outcome to an `AnswerResult`,
   * and the card shows it. A rejection would close the sheet and surface as an unhandled error.
   */
  readonly send: () => Promise<void>;
}

/** The categories whose effect is spending or access: the confirm button and the effect's rule take the danger tone. */
const DANGEROUS: ReadonlySet<OwnerCategory> = new Set<OwnerCategory>(['money', 'access']);

/** The sheet's title: the strictest category's (money, access, legal, release, as the effects are listed). */
const TITLE_ORDER: readonly OwnerCategory[] = ['money', 'access', 'legal', 'release'];

/** The sheet's title key for these categories; the push action's «Ответить как рекомендовано?» without any. */
export function decisionConfirmTitleKey(categories: readonly OwnerCategory[]): string {
  const strictest = TITLE_ORDER.find((category) => categories.includes(category));
  return strictest === undefined
    ? 'answer.decision.confirm.recommendedTitle'
    : `answer.decision.confirm.${strictest}.title`;
}

/** Whether confirming takes the danger tone: any money or access category. */
export function isDangerousDecision(categories: readonly OwnerCategory[]): boolean {
  return categories.some((category) => DANGEROUS.has(category));
}

interface AnswerLine {
  readonly number: number;
  readonly letter: string;
  readonly text: string;
  /** The recommended letter when the choice differs from it, else `null`. */
  readonly recommended: string | null;
}

/**
 * The confirmation of a sensitive decision (#1323, UX spec §3), the content of a kit `Sheet`: bottom sheet on the
 * phone, dialog on the Mac. Each category's effect is named (always, even when the team wrote nothing), then what
 * approval leads to, the cost for money, and the owner's answer question by question. Only «Подтвердить» writes;
 * «Вернуться к вопросу», Esc, the scrim and back write nothing and leave the card as it was.
 */
@Component({
  selector: 'tc-decision-confirm-sheet',
  imports: [Button, Callout, SheetFooter, TranslocoPipe],
  template: `
    <div class="confirm">
      @if (effects().length > 0) {
        <section
          tc-callout
          class="confirm__effect"
          data-testid="decision-effect"
          [id]="effectId"
          [tone]="isDanger ? 'danger' : 'warning'"
        >
          @for (category of effects(); track category) {
            <p [attr.data-category]="category">
              {{ 'answer.decision.confirm.' + category + '.effect' | transloco }}
            </p>
          }
        </section>
      }
      @if (data.ifApproved !== null || isMoney()) {
        <dl class="confirm__facts">
          @if (data.ifApproved; as ifApproved) {
            <div class="confirm__fact">
              <dt>{{ 'questions.outcome.ifApprove' | transloco }}</dt>
              <dd dir="auto">{{ ifApproved }}</dd>
            </div>
          }
          @if (isMoney()) {
            <div
              class="confirm__fact"
              data-testid="decision-cost"
              [class.confirm__fact--missing]="data.costAndRisk === null"
            >
              <dt>{{ 'questions.cost' | transloco }}</dt>
              <dd dir="auto">{{ data.costAndRisk ?? ('questions.costMissing' | transloco) }}</dd>
            </div>
          }
        </dl>
      }
      <div class="confirm__answer">
        <p class="confirm__label">{{ 'answer.decision.confirm.yourAnswer' | transloco }}</p>
        <ul class="confirm__lines" data-testid="decision-lines">
          @for (line of lines; track line.number) {
            <li>
              <span>{{
                'answer.decision.confirm.choiceLine' | transloco: { n: line.number, letter: line.letter }
              }}</span>
              <span dir="auto">{{ line.text }}</span>
              @if (line.recommended; as recommended) {
                <span class="confirm__was">{{
                  'answer.decision.confirm.wasRecommended' | transloco: { letter: recommended }
                }}</span>
              }
            </li>
          }
        </ul>
      </div>
      @if (data.comment !== '') {
        <blockquote class="confirm__comment" dir="auto">{{ data.comment }}</blockquote>
      }
    </div>
    <ng-template tcSheetFooter="primary">
      <button
        tc-button
        type="button"
        data-testid="decision-confirm"
        [variant]="isDanger ? 'danger' : 'primary'"
        [loading]="isSending()"
        [attr.aria-disabled]="isSending() ? 'true' : null"
        (click)="confirm()"
      >
        {{ 'answer.decision.confirm.ok' | transloco }}
      </button>
    </ng-template>
    <ng-template tcSheetFooter="secondary">
      <button
        tc-button
        type="button"
        data-testid="decision-back"
        [attr.aria-disabled]="isSending() ? 'true' : null"
        (click)="back()"
      >
        {{ 'answer.decision.confirm.back' | transloco }}
      </button>
    </ng-template>
  `,
  styleUrl: './decision-confirm-sheet.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DecisionConfirmSheet {
  protected readonly data = inject<DecisionConfirmData>(DIALOG_DATA);
  private readonly ref = inject<DialogRef<boolean>>(DialogRef);

  protected readonly effectId = DECISION_CONFIRM_EFFECT_ID;
  protected readonly isDanger = isDangerousDecision(this.data.categories);
  protected readonly isSending = signal(false);
  protected readonly effects = computed(() =>
    TITLE_ORDER.filter((category) => this.data.categories.includes(category)),
  );
  protected readonly isMoney = computed(() => this.data.categories.includes('money'));
  protected readonly lines: readonly AnswerLine[] = this.data.questions.map((question) => {
    const letter = chosenOf(question, this.data.overrides);
    const recommended = recommendedOf(question);
    return {
      number: question.number,
      letter,
      text: question.options.find((option) => option.letter === letter)?.text ?? '',
      recommended: letter === recommended ? null : recommended,
    };
  });

  /** Writes once: a second tap while the answer is in flight does nothing. */
  protected async confirm(): Promise<void> {
    if (this.isSending()) {
      return;
    }
    this.isSending.set(true);
    try {
      await this.data.send();
    } finally {
      this.isSending.set(false);
      this.ref.close(true);
    }
  }

  protected back(): void {
    if (!this.isSending()) {
      this.ref.close(false);
    }
  }
}
