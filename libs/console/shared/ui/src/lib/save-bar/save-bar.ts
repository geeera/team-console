import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Button } from '../button/button';

let nextBarId = 0;

/**
 * The sticky "Unsaved changes" bar of a settings form (#688 Settings › Team, #1326 «Лимиты»): how many edits wait,
 * `Discard` and `Review and save`. Nothing saves on change; this bar is the only way to the review. When the review
 * cannot open (offline, a value out of its bound) the button stays focusable, `aria-disabled`, with the reason under
 * the count. Every word is the caller's, already translated: the kit knows no domain.
 */
@Component({
  selector: 'tc-save-bar',
  imports: [Button],
  template: `
    <div class="save-bar__text">
      <p class="save-bar__count" data-testid="save-bar-count">{{ countText() }}</p>
      @if (offReason(); as reason) {
        <p class="save-bar__reason" data-testid="save-bar-reason" [id]="reasonId">{{ reason }}</p>
      }
    </div>
    <div class="save-bar__actions">
      <button tc-button type="button" data-testid="save-bar-discard" (click)="discard.emit()">
        {{ discardText() }}
      </button>
      <button
        tc-button
        variant="primary"
        type="button"
        data-testid="save-bar-review"
        [off]="offReason() !== null"
        [attr.aria-disabled]="offReason() === null ? null : 'true'"
        [attr.aria-describedby]="offReason() === null ? null : reasonId"
        (click)="offReason() === null && review.emit()"
      >
        {{ reviewText() }}
      </button>
    </div>
  `,
  styleUrl: './save-bar.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'save-bar',
    role: 'region',
    '[attr.aria-label]': 'label()',
    'data-testid': 'save-bar',
  },
})
export class SaveBar {
  /** The region's name ("Unsaved changes"). */
  readonly label = input.required<string>();
  /** "3 changes", in the language's plural form. */
  readonly countText = input.required<string>();
  readonly discardText = input.required<string>();
  readonly reviewText = input.required<string>();
  /** Why the review cannot open now; `null` when it can. */
  readonly offReason = input<string | null>(null);

  readonly review = output<void>();
  readonly discard = output<void>();

  protected readonly reasonId = `tc-save-bar-reason-${String(nextBarId++)}`;
}
