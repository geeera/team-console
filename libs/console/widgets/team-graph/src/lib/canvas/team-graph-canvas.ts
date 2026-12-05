import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Пульт's night screen (#781, ADR 0012): `tc-night` remaps every token inside to the control-room palette in both
 * themes, over a faint grid and a slow colour field that holds still under reduced motion. The graph lays itself out
 * against this box's width (`tg-canvas` container), not the window's.
 */
@Component({
  selector: 'tc-team-graph-canvas',
  template: `<span class="tg-canvas__field" aria-hidden="true"></span><ng-content />`,
  styleUrl: './team-graph-canvas.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'tc-night' },
})
export class TeamGraphCanvas {}
