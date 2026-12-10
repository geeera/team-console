import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Icon, IconName } from '@console/shared/ui';
import type { SprintTier } from '@shared/contracts';

export type SprintTierIconSize = 'md' | 'sm';

const GLYPHS: Readonly<Record<SprintTier, IconName>> = {
  light: 'tier-light',
  standard: 'tier-standard',
  heavy: 'tier-heavy',
};

/**
 * An issue's tier as a meter of one to three bars on a tile in the tier's tone (the colours of the former tier
 * chips; the bar count alone tells the tier). Decorative: the caller puts the tier's name next to it as text, or as
 * visually hidden text in the same link. Projected content (a `tc-tooltip`) is anchored to the tile.
 */
@Component({
  selector: 'tc-sprint-tier-icon',
  imports: [Icon],
  template: `<tc-icon class="sprint-tier-icon__glyph" [name]="glyph()" /><ng-content />`,
  styleUrl: './sprint-tier-icon.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    // The tile is the kit's icon badge (#1145 S7) on this host, so a projected tooltip still anchors to it.
    class: 'sprint-tier-icon tc-icon-badge',
    '[class.tc-icon-badge--accent]': 'tier() === "standard"',
    '[class.tc-icon-badge--warning]': 'tier() === "heavy"',
    '[class.tc-icon-badge--sm]': 'size() === "sm"',
    '[class.sprint-tier-icon--sm]': 'size() === "sm"',
    '[attr.data-tier]': 'tier()',
  },
})
export class SprintTierIcon {
  readonly tier = input.required<SprintTier>();
  readonly size = input<SprintTierIconSize>('md');

  protected readonly glyph = computed(() => GLYPHS[this.tier()]);
}
