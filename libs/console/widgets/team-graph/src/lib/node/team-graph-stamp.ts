import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslocoPipe } from '@console/shared/i18n';

/**
 * «Влито»: the stamp of Печать, re-inked for the night screen, that lands on «Слияние» when a merge is seen between
 * two reads. Under reduced motion it appears without movement and goes away again. Decorative: the merged counter
 * says the same in words.
 */
@Component({
  selector: 'tc-team-graph-stamp',
  imports: [TranslocoPipe],
  template: `
    <span class="tg-stamp__ring"></span>
    <span class="tg-stamp__seal">{{ 'teamGraph.merge.stamp' | transloco }}</span>
  `,
  styleUrl: './team-graph-stamp.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
})
export class TeamGraphStamp {}
