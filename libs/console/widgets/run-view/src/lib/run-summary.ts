import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { withoutInvisibles } from '@shared/plain-text';

/** Past this many characters, or three lines, a summary is clamped and offers «Показать полностью». */
export const SUMMARY_CLAMP_CHARS = 240;

export function isLongSummary(text: string): boolean {
  return text.length > SUMMARY_CLAMP_CHARS || text.split('\n').length > 3;
}

let nextSummaryId = 0;

/**
 * A step's or a job's owner-facing summary (UX spec #1036 D2): runner or model text, so plain text only — invisible and
 * bidi controls dropped, `dir="auto"`, wrapped anywhere — clamped to three lines with a toggle.
 */
@Component({
  selector: 'tc-run-summary',
  imports: [TranslocoPipe],
  template: `
    <p
      class="run-summary"
      data-testid="run-summary"
      dir="auto"
      [id]="id"
      [class.run-summary--clamped]="isLong() && !isOpen()"
    >
      {{ shown() }}
    </p>
    @if (isLong()) {
      <button
        type="button"
        class="run-summary__toggle"
        data-testid="run-summary-toggle"
        [attr.aria-expanded]="isOpen()"
        [attr.aria-controls]="id"
        (click)="isOpen.set(!isOpen())"
      >
        {{ (isOpen() ? 'run.step.summaryLess' : 'run.step.summaryMore') | transloco }}
      </button>
    }
  `,
  styles: `
    :host {
      display: block;
    }

    .run-summary {
      margin: 0;
      white-space: pre-line;
      overflow-wrap: anywhere;
      font-size: var(--fs-sm);
    }

    .run-summary--clamped {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
      line-clamp: 3;
      overflow: hidden;
    }

    .run-summary__toggle {
      min-height: var(--control-h-touch);
      padding: 0;
      border: 0;
      background: none;
      color: var(--accent-text);
      font: inherit;
      font-size: var(--fs-sm);
      cursor: pointer;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RunSummary {
  readonly text = input.required<string>();

  protected readonly id = `tc-run-summary-${nextSummaryId++}`;
  protected readonly isOpen = signal(false);
  protected readonly shown = computed(() => withoutInvisibles(this.text()));
  protected readonly isLong = computed(() => isLongSummary(this.shown()));
}
