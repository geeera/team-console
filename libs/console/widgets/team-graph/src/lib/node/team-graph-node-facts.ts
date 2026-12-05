import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { TeamGraphNodeView, TeamGraphTone } from '@console/entities/team-graph';
import { TranslocoPipe } from '@console/shared/i18n';
import { Chip, Icon, LiveDot, type IconName } from '@console/shared/ui';
import { tierNameKeyOf } from '../team-graph-words';
import { TeamGraphModel } from './team-graph-model';

/** A state is an icon and a word, never a colour alone. */
const TONE_ICONS: Readonly<Record<TeamGraphTone, IconName | null>> = {
  idle: null,
  queued: 'clock',
  working: null,
  waiting: 'alert',
  problem: 'alert',
  off: 'minus',
};

/** What a stage does now, drawn inside its node: the state, the developer tiers, notes and the item chips. */
@Component({
  selector: 'tc-team-graph-node-facts',
  imports: [Chip, Icon, LiveDot, TeamGraphModel, TranslocoPipe],
  templateUrl: './team-graph-node-facts.html',
  styleUrl: './team-graph-node-facts.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.tg-facts--compact]': 'isCompact()' },
})
export class TeamGraphNodeFacts {
  readonly node = input.required<TeamGraphNodeView>();
  /** The phone's gate row: the state alone; the rule, verdict and items are in the details. */
  readonly isCompact = input(false);

  protected readonly toneIcon = computed(() => TONE_ICONS[this.node().tone]);
  protected readonly tierKey = tierNameKeyOf;
}
