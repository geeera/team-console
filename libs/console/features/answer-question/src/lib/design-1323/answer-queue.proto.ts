import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  type WritableSignal,
} from '@angular/core';
import {
  Button,
  DIALOG_DATA,
  DialogRef,
  isPhoneSignal,
  Meter,
  Sheet,
  SheetCloseGuard,
  SheetFooter,
  StateBlock,
} from '@console/shared/ui';
import { fill, type ProtoCopy } from './owner-decisions.copy';
import { isSensitive, type ProtoItem } from './owner-decisions.mock';
import { ProtoDecisionConfirm, type DecisionConfirmData } from './decision-confirm.proto';
import {
  changesOf,
  type Choices,
  ProtoAnswerRow,
  ProtoOptionCard,
  recommendedChoices,
} from './option-answer.proto';

function itemAt(items: readonly ProtoItem[], index: number): ProtoItem {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`prototype queue: no item at ${index}`);
  }
  return item;
}

/** How long the ink stamp holds before the next card (the list's `STAMP_HOLD_MS`). */
const STAMP_HOLD_MS = 900;

export type QueuePhase = 'card' | 'stamp' | 'end-clear' | 'end-skipped';

export interface AnswerQueueData {
  readonly copy: ProtoCopy;
  readonly items: readonly ProtoItem[];
  readonly start: number;
  readonly phase: QueuePhase;
  readonly choices?: Choices | undefined;
  readonly comment?: string | undefined;
  /** The live «2 из 5» for the sheet's subtitle. */
  readonly position: WritableSignal<string>;
}

/**
 * «Ответить по очереди» (UX spec §4): the content of a kit `Sheet` — `size: 'full'` with the head action on the phone
 * (Закрыть · title and «2 из 5» · Пропустить, the answer row pinned at the bottom), the `wide` dialog on the Mac
 * (the answer row in the frame's footer, «Пропустить» quiet on its left). The set is fixed when the queue opens.
 */
@Component({
  selector: 'tc-proto-answer-queue',
  imports: [Button, Meter, ProtoAnswerRow, ProtoOptionCard, SheetFooter, StateBlock],
  template: `
    <div class="qz" [class.qz--phone]="isPhone()">
      @if (isCardPhase()) {
        <tc-meter
          class="qz__meter"
          [value]="index() + (phase() === 'stamp' ? 1 : 0)"
          [max]="items().length"
        />
      }
      <div class="qz__scroll">
        @switch (phase()) {
          @case ('end-clear') {
            <div class="qz__end">
              <tc-state-block
                kind="empty"
                [stamp]="data.copy.clearStamp"
                [pressed]="true"
                [title]="data.copy.clearTitle"
              >
                <button tc-button tc-state-action type="button" (click)="ref.close()">
                  {{ data.copy.close }}
                </button>
              </tc-state-block>
            </div>
          }
          @case ('end-skipped') {
            <div class="qz__end">
              <tc-state-block
                kind="empty"
                icon="inbox"
                [title]="fill(data.copy.endSkipped, { answered: 3, skipped: 2 })"
              >
                <button tc-button tc-state-action variant="primary" type="button">
                  {{ data.copy.reviewSkipped }}
                </button>
                <button tc-button tc-state-action type="button" (click)="ref.close()">
                  {{ data.copy.close }}
                </button>
              </tc-state-block>
              <div class="qz__arrived">
                <p>{{ fill(data.copy.newArrived, { n: 1 }) }}</p>
                <button tc-button size="sm" type="button">{{ data.copy.answerNew }}</button>
              </div>
            </div>
          }
          @default {
            @for (proto of [current()]; track proto.item.number) {
              <tc-proto-option-card
                class="qz__card m-push"
                [proto]="proto"
                [copy]="data.copy"
                [showProject]="true"
                [(choices)]="choices"
                [(comment)]="comment"
                [stamp]="phase() === 'stamp' ? 'positive' : null"
                [showRow]="false"
                inQueue
              />
            }
          }
        }
      </div>
      @if (isPhone() && isCardPhase()) {
        <div class="qz__pinned">
          <tc-proto-answer-row
            [copy]="data.copy"
            [label]="current().item.context?.summary ?? current().item.title"
            [isChanged]="isChanged()"
            [pending]="phase() === 'stamp'"
            (primary)="answer()"
          />
        </div>
      }
    </div>
    @if (isCardPhase()) {
      @if (isPhone()) {
        <ng-template tcSheetFooter="primary">
          <button tc-button variant="quiet" type="button" (click)="skip()">{{ data.copy.skip }}</button>
        </ng-template>
      } @else {
        <ng-template tcSheetFooter>
          <button tc-button variant="quiet" type="button" class="qz__skip" (click)="skip()">
            {{ data.copy.skip }}
          </button>
        </ng-template>
        <ng-template tcSheetFooter="secondary">
          <button tc-button type="button">{{ data.copy.reject }}</button>
        </ng-template>
        <ng-template tcSheetFooter="primary">
          <button
            tc-button
            variant="primary"
            type="button"
            [loading]="phase() === 'stamp'"
            (click)="answer()"
          >
            {{ isChanged() ? data.copy.answerThisWay : data.copy.asRecommended }}
          </button>
        </ng-template>
      }
    }
  `,
  styles: `
    :host {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-height: 0;
    }

    .qz {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-4);
    }

    /* Phone: the full layer is a column — meter, the card's own scroller, the pinned answer row. */
    .qz--phone {
      display: flex;
      flex: 1;
      flex-direction: column;
      gap: 0;
      min-height: 0;
    }

    .qz--phone .qz__scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: var(--space-4);
    }

    .qz__pinned {
      flex: none;
      padding: var(--space-3) var(--space-4) calc(var(--space-3) + var(--safe-bottom));
      border-top: var(--border-w) solid var(--border);
      background: var(--surface);
      box-shadow: var(--shadow-1);
    }

    .qz__end {
      display: grid;
      gap: var(--space-5);
      padding-block: var(--space-8);
    }

    .qz__arrived {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: var(--space-2) var(--space-3);
      padding: var(--space-3);
      border: var(--border-w) dashed var(--border-strong);
      border-radius: var(--r-md);
      color: var(--text-2);
      font-size: var(--fs-sm);
    }

    .qz__arrived p {
      margin: 0;
    }

    .qz__skip {
      margin-inline-end: auto;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-proto-answer-queue' },
})
export class ProtoAnswerQueue {
  protected readonly data = inject<AnswerQueueData>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<void>>(DialogRef);
  private readonly sheet = inject(Sheet);
  private readonly guard = inject(SheetCloseGuard);
  protected readonly isPhone = isPhoneSignal();
  protected readonly fill = fill;

  protected readonly items = signal(this.data.items);
  protected readonly index = signal(this.data.start);
  protected readonly phase = signal<QueuePhase>(this.data.phase);
  protected readonly current = computed(() => itemAt(this.items(), this.index()));
  protected readonly choices = signal<Choices>(
    this.data.choices ?? recommendedChoices(itemAt(this.data.items, this.data.start).questions),
  );
  protected readonly comment = signal(this.data.comment ?? '');
  protected readonly isChanged = computed(
    () => changesOf(this.current().questions, this.choices()).length > 0,
  );
  protected readonly isCardPhase = computed(() => this.phase() === 'card' || this.phase() === 'stamp');

  constructor() {
    this.syncPosition();
    // Closing with an unsent change asks first (UX spec §4.4).
    this.guard.intercept(() => void this.requestClose());
    this.ref.disableClose = true;
  }

  async requestClose(): Promise<void> {
    if (this.isCardPhase() && (this.isChanged() || this.comment().trim() !== '')) {
      const leave = await this.sheet.confirm({
        title: this.data.copy.leaveTitle,
        message: this.data.copy.leaveMessage,
        confirmLabel: this.data.copy.leaveOk,
        cancelLabel: this.data.copy.leaveStay,
      });
      if (!leave) {
        return;
      }
    }
    this.ref.close();
  }

  protected async answer(): Promise<void> {
    if (this.phase() !== 'card') {
      return;
    }
    const proto = this.current();
    if (isSensitive(proto.item.category)) {
      const ref = this.sheet.open<boolean, DecisionConfirmData>(ProtoDecisionConfirm, {
        title: this.data.copy.confirm[proto.item.category].title,
        role: 'alertdialog',
        data: {
          copy: this.data.copy,
          proto,
          choices: this.choices(),
          comment: this.comment(),
          category: proto.item.category,
        },
      });
      const confirmed = await new Promise<boolean | undefined>((resolve) =>
        ref.closed.subscribe((value) => resolve(value)),
      );
      if (confirmed !== true) {
        return;
      }
    }
    this.phase.set('stamp');
    setTimeout(() => this.advance(), STAMP_HOLD_MS);
  }

  protected skip(): void {
    this.advance();
  }

  private advance(): void {
    const next = this.index() + 1;
    if (next >= this.items().length) {
      this.phase.set('end-clear');
      this.syncPosition();
      return;
    }
    this.index.set(next);
    this.choices.set(recommendedChoices(itemAt(this.items(), next).questions));
    this.comment.set('');
    this.phase.set('card');
    this.syncPosition();
  }

  private syncPosition(): void {
    this.data.position.set(
      this.isCardPhase()
        ? fill(this.data.copy.position, { pos: this.index() + 1, total: this.items().length })
        : '',
    );
  }
}
