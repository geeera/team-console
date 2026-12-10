import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { TranslocoService } from '@console/shared/i18n';
import { Button, Callout, DIALOG_DATA, DialogRef, SheetFooter } from '@console/shared/ui';
import { fill, type ProtoCopy } from './owner-decisions.copy';
import type { ProtoItem, SensitiveCategory } from './owner-decisions.mock';
import { type Choices, recommendedOf } from './option-answer.proto';

export interface DecisionConfirmData {
  readonly copy: ProtoCopy;
  readonly proto: ProtoItem;
  readonly choices: Choices;
  readonly comment: string;
  /** `null`: the push action on a scope or design item — «Ответить как рекомендовано?», no effect line. */
  readonly category: SensitiveCategory | null;
}

/** The tone of the confirm button and the effect's rule (UX spec §3): danger for money and access. */
export function isDangerous(category: SensitiveCategory | null): boolean {
  return category === 'money' || category === 'access';
}

/**
 * The category confirmation (UX spec §3), the content of a kit `Sheet`: bottom sheet on the phone, dialog on the
 * Mac. The effect is always named, then what approval leads to, the cost for money, and the owner's answer line by
 * line. Only «Подтвердить» writes.
 */
@Component({
  selector: 'tc-proto-decision-confirm',
  imports: [Button, Callout, SheetFooter],
  template: `
    <div class="dc">
      @if (data.category; as category) {
        <section tc-callout [tone]="danger ? 'danger' : 'warning'" class="dc__effect" id="tc-proto-dc-effect">
          <p>{{ data.copy.confirm[category].effect }}</p>
        </section>
      }
      @if (facts().length > 0) {
        <dl class="dc__facts">
          @for (fact of facts(); track fact.label) {
            <div class="dc__fact" [class.dc__fact--missing]="fact.missing">
              <dt>{{ fact.label }}</dt>
              <dd>{{ fact.text }}</dd>
            </div>
          }
        </dl>
      }
      <div class="dc__answer">
        <p class="dc__label tc-kicker">{{ data.copy.yourAnswer }}</p>
        <ul class="dc__lines">
          @for (line of lines(); track line.number) {
            <li>
              <span class="dc__line-head">{{ line.head }}</span>
              <span dir="auto">{{ line.text }}</span>
              @if (line.was) {
                <span class="dc__was">{{ line.was }}</span>
              }
            </li>
          }
        </ul>
      </div>
      @if (data.comment) {
        <blockquote class="dc__comment" dir="auto">«{{ data.comment }}»</blockquote>
      }
    </div>
    <ng-template tcSheetFooter="primary">
      <button tc-button type="button" [variant]="danger ? 'danger' : 'primary'" (click)="ref.close(true)">
        {{ data.copy.confirmOk }}
      </button>
    </ng-template>
    <ng-template tcSheetFooter="secondary">
      <button tc-button type="button" (click)="ref.close(false)">{{ data.copy.confirmBack }}</button>
    </ng-template>
  `,
  styles: `
    .dc {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-4);
    }

    .dc__effect p {
      color: var(--text);
      font-size: var(--fs-md);
      line-height: var(--lh-body);
    }

    .dc__facts {
      display: grid;
      gap: var(--space-2);
      margin: 0;
    }

    .dc__fact {
      padding: var(--space-2) var(--space-3);
      border: var(--border-w) solid var(--border);
      border-radius: var(--r-md);
      background: var(--surface-2);
    }

    .dc__fact dt {
      color: var(--text-2);
      font-size: var(--fs-xs);
      font-weight: var(--fw-semibold);
    }

    .dc__fact dd {
      margin: var(--space-1) 0 0;
      color: var(--text);
      font-size: var(--fs-sm);
      line-height: var(--lh-snug);
    }

    .dc__fact--missing dd {
      color: var(--warning-text);
    }

    .dc__label {
      margin: 0 0 var(--space-2);
      color: var(--text-2);
    }

    .dc__lines {
      display: grid;
      gap: var(--space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .dc__lines li {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-1) var(--space-2);
      padding: var(--space-2) var(--space-3);
      border-radius: var(--r-md);
      background: var(--accent-soft);
      color: var(--accent-text);
      font-size: var(--fs-sm);
      font-weight: var(--fw-semibold);
      line-height: var(--lh-snug);
    }

    .dc__was {
      color: var(--warning-text);
      font-weight: var(--fw-regular);
    }

    .dc__comment {
      margin: 0;
      padding-inline-start: var(--space-3);
      border-inline-start: var(--border-w-strong) solid var(--border-strong);
      color: var(--text-2);
      font-size: var(--fs-sm);
      font-style: italic;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProtoDecisionConfirm {
  protected readonly data = inject<DecisionConfirmData>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<boolean>>(DialogRef);
  private readonly transloco = inject(TranslocoService);
  protected readonly danger = isDangerous(this.data.category);

  protected readonly facts = computed(() => {
    const { copy, proto, category } = this.data;
    const context = proto.item.context;
    const facts: { label: string; text: string; missing: boolean }[] = [];
    if (context?.ifApproved) {
      facts.push({ label: copy.ifApproved, text: context.ifApproved, missing: false });
    }
    if (category === 'money') {
      const cost = context?.costAndRisk ?? null;
      facts.push({
        label: copy.cost,
        text: cost ?? this.transloco.translate('questions.costMissing'),
        missing: cost === null,
      });
    }
    return facts;
  });

  protected readonly lines = computed(() => {
    const { copy, proto, choices } = this.data;
    return proto.questions.map((question) => {
      const letter = choices[question.number] ?? recommendedOf(question);
      const option = question.options.find((candidate) => candidate.letter === letter);
      const recommended = recommendedOf(question);
      return {
        number: question.number,
        head: fill(copy.choiceLine, { n: question.number, letter, text: '' }).trim(),
        text: option?.text ?? '',
        was: letter === recommended ? null : fill(copy.wasRecommended, { letter: recommended }),
      };
    });
  });
}
