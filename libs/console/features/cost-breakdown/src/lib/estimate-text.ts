import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';

const SIGN = '≈';

/** A figure whose «≈» is spoken as a word: screen readers read the sign inconsistently (#1562 UX §8). */
@Component({
  selector: 'tc-estimate-text',
  imports: [TranslocoPipe],
  template: `{{ parts()[0] }}
    @if (parts()[1] !== undefined) {
      <span aria-hidden="true">≈</span><span class="tc-sr-only">{{ 'cost.sr.estimate' | transloco }}</span
      >{{ parts()[1] }}
    }`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EstimateText {
  readonly text = input.required<string>();
  protected readonly parts = computed(() => this.text().split(SIGN));
}
