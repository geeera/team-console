import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { TEAM_GRAPH_NODES, type TeamGraphNodeView, type TeamGraphTone } from '@console/entities/team-graph';
import { TranslocoPipe } from '@console/shared/i18n';
import { Chip, Icon, LiveDot, TeamGlyph, type IconName } from '@console/shared/ui';
import { modelNameKeyOf, nodeNameKeyOf, tierNameKeyOf } from '../team-graph-words';

const TONE_ICONS: Readonly<Record<TeamGraphTone, IconName | null>> = {
  idle: null,
  queued: 'clock',
  working: null,
  waiting: 'alert',
  problem: 'alert',
  off: 'minus',
};

/** One full turn of the load ring, in the ring's own units (r = 21 in a 48-unit box). */
const RING_LENGTH = 2 * Math.PI * 21;

/**
 * One stage of the team graph (#781 S3): a real button whose accessible name is the parent's `label` (the whole
 * stage in words); everything drawn inside is for the eye. Its tab stop is the graph's roving one.
 */
@Component({
  selector: 'tc-team-graph-node',
  imports: [Chip, Icon, LiveDot, TeamGlyph, TranslocoPipe],
  templateUrl: './team-graph-node.html',
  styleUrl: './team-graph-node.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-node]': 'node().id',
    '[attr.data-family]': 'node().family',
    '[attr.data-tone]': 'isSkeleton() ? null : node().tone',
    '[style.grid-area]': 'node().id',
    '[style.--i]': 'order()',
    '[class.tg-node--live]': 'node().isLive && !isSkeleton()',
    '[class.tg-node--skeleton]': 'isSkeleton()',
    '[class.tg-node--selected]': 'isSelected()',
    '[class.tg-node--stamp]': 'isStamping()',
    '[class.tg-node--tight]': 'isTight()',
    '[class.tg-node--compact]': 'isCompact()',
  },
})
export class TeamGraphNode {
  readonly node = input.required<TeamGraphNodeView>();
  readonly label = input.required<string>();
  readonly isSelected = input(false);
  readonly isSkeleton = input(false);
  readonly isFocusable = input(false);
  /** Little room (beside the open details, in the phone's gate row): the glyph goes above the title. */
  readonly isTight = input(false);
  /** The phone's gate row: the essentials only; the rule, verdict and items are in the details. */
  readonly isCompact = input(false);
  /** A merge was seen since the last read: the «Влито» stamp lands here. */
  readonly isStamping = input(false);
  readonly opened = output<void>();

  protected readonly ringLength = RING_LENGTH;
  /** The entrance stagger follows the flow. */
  protected readonly order = computed(() => TEAM_GRAPH_NODES.indexOf(this.node().id));
  protected readonly nameKey = computed(() => nodeNameKeyOf(this.node().id));
  protected readonly toneIcon = computed(() => TONE_ICONS[this.node().tone]);
  protected readonly singleTier = computed(() => {
    const tiers = this.node().tiers;
    return tiers.length === 1 ? tiers[0] : null;
  });
  protected readonly ringOffset = computed(() => {
    const load = this.node().load;
    return load === null || load.capacity === 0
      ? RING_LENGTH
      : RING_LENGTH * (1 - Math.min(1, load.running / load.capacity));
  });

  protected readonly modelKey = modelNameKeyOf;
  protected readonly tierKey = tierNameKeyOf;
}
