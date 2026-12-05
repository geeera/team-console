import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { TEAM_GRAPH_NODES, type TeamGraphNodeView } from '@console/entities/team-graph';
import { TranslocoPipe } from '@console/shared/i18n';
import { nodeNameKeyOf } from '../team-graph-words';
import { TeamGraphGlyph } from './team-graph-glyph';
import { TeamGraphModel } from './team-graph-model';
import { TeamGraphNodeFacts } from './team-graph-node-facts';
import { TeamGraphStamp } from './team-graph-stamp';

/**
 * One stage of the team graph (#781 S3): a real button whose accessible name is the parent's `label` (the whole
 * stage in words); everything drawn inside is for the eye. Its tab stop is the graph's roving one.
 */
@Component({
  selector: 'tc-team-graph-node',
  imports: [TeamGraphGlyph, TeamGraphModel, TeamGraphNodeFacts, TeamGraphStamp, TranslocoPipe],
  templateUrl: './team-graph-node.html',
  styleUrl: './team-graph-node.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-node]': 'node().id',
    '[attr.data-family]': 'node().family',
    '[attr.data-tone]': 'isSkeleton() ? null : node().tone',
    '[style.grid-area]': 'node().id',
    '[style.--i]': 'order()',
    // The family hue every part of the stage reads (`--role-*`, remapped to the night palette by the canvas).
    '[style.--fam]': "'var(--role-' + node().family + ')'",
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

  /** The entrance stagger follows the flow. */
  protected readonly order = computed(() => TEAM_GRAPH_NODES.indexOf(this.node().id));
  protected readonly nameKey = computed(() => nodeNameKeyOf(this.node().id));
  protected readonly singleTier = computed(() => {
    const tiers = this.node().tiers;
    return tiers.length === 1 ? tiers[0] : null;
  });
}
