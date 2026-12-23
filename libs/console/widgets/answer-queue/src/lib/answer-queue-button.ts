import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { Button, type ButtonSize } from '@console/shared/ui';
import type { AnswerQueueSource } from './answer-queue.model';
import { AnswerQueueOpener } from './answer-queue-opener';

/** With one waiting item the card is already the queue (UX spec §4.1). */
export const QUEUE_MIN_ITEMS = 2;

/**
 * «Ответить по очереди · n» (#1323) over a list: the owner's way to go through every waiting item one by one. Shown
 * only with two or more items this caller may answer — so never to a member, whose list has none.
 */
@Component({
  selector: 'tc-answer-queue-button',
  imports: [Button, TranslocoPipe],
  template: `
    @if (count() >= minItems) {
      <button
        tc-button
        type="button"
        variant="secondary"
        class="answer-queue-button"
        [size]="size()"
        data-testid="queue-start"
        aria-haspopup="dialog"
        [attr.aria-disabled]="isOpen() ? 'true' : null"
        (click)="open()"
      >
        {{ 'queue.start' | transloco: { n: count() } }}
      </button>
    }
  `,
  styles: `
    :host {
      display: contents;
    }

    @media (max-width: 519.98px) {
      .answer-queue-button {
        width: 100%;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AnswerQueueButton {
  private readonly opener = inject(AnswerQueueOpener);

  /** The list the queue goes through; `null` until it is on the page. */
  readonly source = input.required<AnswerQueueSource | null>();
  /** A page header's actions are `md`, like the header's other buttons; a toolbar keeps `sm`. */
  readonly size = input<ButtonSize>('sm');

  protected readonly minItems = QUEUE_MIN_ITEMS;
  protected readonly count = computed(() => this.source()?.queueItems().length ?? 0);
  protected readonly isOpen = this.opener.isOpen;

  async open(): Promise<void> {
    const source = this.source();
    if (source !== null) {
      await this.opener.open(source, source.queueItems());
    }
  }
}
