import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';
import { textSegmentsOf } from './decision-log.model';

/**
 * A stored decision text drawn as plain text (#1327 UX §4.6): never HTML or markdown, links not made clickable, line
 * breaks kept. Search hits get `<mark>`; a stored redaction reads «[секрет скрыт]», its kind never shown.
 */
@Component({
  selector: 'tc-decision-text',
  imports: [TranslocoPipe],
  template: `@for (segment of segments(); track $index) {
    @switch (segment.kind) {
      @case ('hit') {
        <mark class="decision-text__hit">{{ segment.text }}</mark>
      }
      @case ('redacted') {
        <span
          class="decision-text__secret"
          role="img"
          [attr.aria-label]="'decisions.redactedSr' | transloco"
          >{{ 'decisions.redacted' | transloco }}</span
        >
      }
      @default {
        {{ segment.text }}
      }
    }
  }`,
  styles: `
    :host {
      white-space: pre-line;
      overflow-wrap: anywhere;
    }

    .decision-text__hit {
      background: var(--warning-soft);
      color: inherit;
      text-decoration: underline var(--border-w-strong) var(--warning-text);
      text-underline-offset: var(--space-px);
      border-radius: var(--r-xs);
    }

    .decision-text__secret {
      padding: 0 var(--space-1);
      border-radius: var(--r-xs);
      background: var(--bg-sunken);
      color: var(--text-2);
      font-family: var(--font-mono);
      font-size: var(--fs-xs);
      white-space: nowrap;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DecisionText {
  readonly text = input.required<string>();
  /** Lower-cased search words to mark; none marks nothing. */
  readonly terms = input<readonly string[]>([]);

  protected readonly segments = computed(() => textSegmentsOf(this.text(), this.terms()));
}
