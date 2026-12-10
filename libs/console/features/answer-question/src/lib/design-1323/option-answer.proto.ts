import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
  output,
} from '@angular/core';
import { QuestionCard } from '@console/entities/question';
import { TranslocoPipe } from '@console/shared/i18n';
import {
  Button,
  Callout,
  type CardStamp,
  Chip,
  ChoiceGroup,
  Choice,
  Field,
  FieldControl,
  Icon,
  Receipt,
  Seal,
  StateBlock,
} from '@console/shared/ui';
import type { OwnerQuestionDto } from '@shared/contracts';
import { fill, type ProtoCopy } from './owner-decisions.copy';
import type { ProtoItem } from './owner-decisions.mock';

/** Question number → chosen letter. */
export type Choices = Readonly<Record<number, string>>;
export type CardMode = 'owner' | 'member';
export type CardBanner = 'changed' | 'already' | null;
export type CardFailure = 'offline' | null;

export interface ChangedChoice {
  readonly number: number;
  readonly chosen: string;
  readonly recommended: string;
}

export function recommendedOf(question: OwnerQuestionDto): string {
  return question.options.find((option) => option.recommended)?.letter ?? 'a';
}

export function recommendedChoices(questions: readonly OwnerQuestionDto[]): Choices {
  return Object.fromEntries(questions.map((question) => [question.number, recommendedOf(question)]));
}

export function changesOf(
  questions: readonly OwnerQuestionDto[],
  choices: Choices,
): readonly ChangedChoice[] {
  return questions
    .map((question) => ({
      number: question.number,
      chosen: choices[question.number] ?? recommendedOf(question),
      recommended: recommendedOf(question),
    }))
    .filter((change) => change.chosen !== change.recommended);
}

let nextInstance = 0;

/** «Как рекомендовано» / «Ответить так» and «Отклонить» (UX spec §2.2 point 3). */
@Component({
  selector: 'tc-proto-answer-row',
  imports: [Button],
  template: `
    <div class="row" role="group" [attr.aria-label]="label()">
      <button
        tc-button
        type="button"
        variant="primary"
        [loading]="pending()"
        [attr.aria-disabled]="pending() ? 'true' : null"
        (click)="primary.emit()"
      >
        {{ isChanged() ? copy().answerThisWay : copy().asRecommended }}
      </button>
      <button
        tc-button
        type="button"
        [attr.aria-disabled]="pending() ? 'true' : null"
        (click)="reject.emit()"
      >
        {{ copy().reject }}
      </button>
    </div>
  `,
  styles: `
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }

    /* As the answer row today: equal halves on the phone, a long label takes the full row. */
    @media (max-width: 519.98px) {
      .row > * {
        flex: 1 1 0;
        min-width: max-content;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProtoAnswerRow {
  readonly copy = input.required<ProtoCopy>();
  readonly label = input('');
  readonly isChanged = input(false, { transform: booleanAttribute });
  readonly pending = input(false, { transform: booleanAttribute });
  readonly primary = output<void>();
  readonly reject = output<void>();
}

/**
 * The option card's answer block (UX spec §2): one radio group per owner question with the recommendation
 * preselected, the «Изменено» line and the change summary, the comment, the answer row, and the safety states.
 * Projected into `tc-question-card` as its `[tc-question-actions]`, so everything above the questions stays the card.
 */
@Component({
  selector: 'tc-proto-option-answer',
  imports: [
    Button,
    Callout,
    Chip,
    Choice,
    ChoiceGroup,
    Field,
    FieldControl,
    Icon,
    ProtoAnswerRow,
    StateBlock,
    TranslocoPipe,
  ],
  templateUrl: './option-answer.proto.html',
  styleUrl: './option-answer.proto.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-proto-option-answer' },
})
export class ProtoOptionAnswer {
  readonly proto = input.required<ProtoItem>();
  readonly copy = input.required<ProtoCopy>();
  readonly choices = model.required<Choices>();
  readonly comment = model('');
  readonly mode = input<CardMode>('owner');
  readonly banner = input<CardBanner>(null);
  readonly failure = input<CardFailure>(null);
  readonly pending = input(false, { transform: booleanAttribute });
  /** Off in the queue, which pins the row itself (UX spec §4.2). */
  readonly showRow = input(true, { transform: booleanAttribute });
  readonly inQueue = input(false, { transform: booleanAttribute });
  readonly primary = output<void>();
  readonly reject = output<void>();
  readonly retry = output<void>();
  readonly bannerAction = output<void>();

  protected readonly fill = fill;
  protected readonly id = `tc-proto-od-${nextInstance++}`;
  protected readonly changes = computed(() => changesOf(this.proto().questions, this.choices()));
  protected readonly isChanged = computed(() => this.changes().length > 0);

  protected legendOf(question: OwnerQuestionDto): string {
    return `${fill(this.copy().number, { n: question.number })} ${question.text}`;
  }

  protected chosenOf(question: OwnerQuestionDto): string {
    return this.choices()[question.number] ?? recommendedOf(question);
  }

  protected isQuestionChanged(question: OwnerQuestionDto): boolean {
    return this.chosenOf(question) !== recommendedOf(question);
  }

  protected recommendedOf = recommendedOf;

  protected choose(question: OwnerQuestionDto, letter: string): void {
    this.choices.update((choices) => ({ ...choices, [question.number]: letter }));
  }

  protected restore(question: OwnerQuestionDto): void {
    this.choose(question, recommendedOf(question));
  }

  protected onComment(event: Event): void {
    if (event.target instanceof HTMLTextAreaElement) {
      this.comment.set(event.target.value);
    }
  }
}

/** The receipt after the stamp (UX spec §2.5): «Решено» and what was chosen. */
@Component({
  selector: 'tc-proto-decided-receipt',
  imports: [Button, Chip, Icon, Receipt, Seal],
  template: `
    <tc-receipt tone="positive" flush [hasGlyph]="false">
      <span tc-receipt-verb class="verb">
        <tc-seal class="tc-pult-only" tone="ink" [label]="copy().decided" />
        <tc-chip tone="success"><tc-icon name="check" size="sm" />{{ copy().decided }}</tc-chip>
      </span>
      <span tc-receipt-detail dir="auto">
        {{ proto().item.context?.summary }} —
        @if (changed(); as change) {
          {{ fill(copy().receiptChangedOne, { n: change.number, letter: change.chosen }) }}
        } @else {
          {{ copy().receiptRecommended }}
        }
      </span>
      <span tc-receipt-meta>
        {{ fill(copy().receiptMeta, { n: proto().item.number, time: '14:32' }) }} ·
        <a class="link" [href]="proto().item.url"
          >{{ copy().receiptOpen }}<tc-icon name="external" size="sm"
        /></a>
      </span>
    </tc-receipt>
    @if (moreWaiting() > 0) {
      <button tc-button variant="quiet" type="button" class="more">
        {{ fill(copy().moreWaiting, { n: moreWaiting() }) }}<tc-icon name="chevron-right" size="sm" />
      </button>
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-2);
    }

    .verb {
      display: contents;
    }

    .verb tc-seal {
      margin-inline-end: var(--space-2);
    }

    .link {
      display: inline-flex;
      align-items: center;
      gap: var(--space-1);
      color: var(--accent-text);
      text-underline-offset: var(--space-1);
    }

    .more {
      justify-self: start;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProtoDecidedReceipt {
  readonly proto = input.required<ProtoItem>();
  readonly copy = input.required<ProtoCopy>();
  readonly changed = input<ChangedChoice | null>(null);
  readonly moreWaiting = input(0);
  protected readonly fill = fill;
}

/** The option card: today's card with the answer block projected (one component for the list, queue and task). */
@Component({
  selector: 'tc-proto-option-card',
  imports: [QuestionCard, ProtoOptionAnswer],
  template: `
    <tc-question-card [item]="proto().item" [showProject]="showProject()" [stamp]="stamp()">
      <tc-proto-option-answer
        tc-question-actions
        [proto]="proto()"
        [copy]="copy()"
        [(choices)]="choices"
        [(comment)]="comment"
        [mode]="mode()"
        [banner]="banner()"
        [failure]="failure()"
        [pending]="pending()"
        [showRow]="showRow()"
        [inQueue]="inQueue()"
        (primary)="primary.emit()"
        (reject)="reject.emit()"
        (retry)="retry.emit()"
        (bannerAction)="bannerAction.emit()"
      />
    </tc-question-card>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProtoOptionCard {
  readonly proto = input.required<ProtoItem>();
  readonly copy = input.required<ProtoCopy>();
  readonly choices = model.required<Choices>();
  readonly comment = model('');
  readonly showProject = input(true, { transform: booleanAttribute });
  readonly stamp = input<CardStamp | null>(null);
  readonly mode = input<CardMode>('owner');
  readonly banner = input<CardBanner>(null);
  readonly failure = input<CardFailure>(null);
  readonly pending = input(false, { transform: booleanAttribute });
  readonly showRow = input(true, { transform: booleanAttribute });
  readonly inQueue = input(false, { transform: booleanAttribute });
  readonly primary = output<void>();
  readonly reject = output<void>();
  readonly retry = output<void>();
  readonly bannerAction = output<void>();
}
